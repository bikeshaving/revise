import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {consolidate, Edit, factor, Subseq as S} from "../src/edit";
import {EditableState} from "../src/state";
import type {
	EditId,
	StateMessage,
	StateSnapshot,
	StateVersion,
} from "../src/state";

const test = suite("Merging");

const _publish = Symbol.for("EditableState._publish");
const _receive = Symbol.for("EditableState._receive");
const _revertEdits = Symbol.for("EditableState._revertEdits");
const _reverting = Symbol.for("EditableState._reverting");
const _has = Symbol.for("EditableState._has");

/**
 * Drives the log of an EditableState directly: edits as written, without
 * history, and reverts of any edits, which undo alone could not reach.
 */
class Copy {
	readonly state: EditableState;

	constructor(id: string, value = "", snapshot?: StateSnapshot) {
		this.state = new EditableState(snapshot ? {id, snapshot} : {id, value});
	}

	get site(): string {
		return this.state.id;
	}

	get value(): string {
		return this.state.value;
	}

	get size(): number {
		return this.state.size;
	}

	get version(): StateVersion {
		return this.state.version;
	}

	get trimmed(): StateVersion {
		return this.state.trimmed;
	}

	static from(id: string, snapshot: StateSnapshot): Copy {
		return new Copy(id, "", snapshot);
	}

	/** Makes an edit as written, even one which changes nothing. */
	edit(edit: Edit): StateMessage {
		return (this.state as any)[_publish](edit);
	}

	receive(message: StateMessage): Edit | null {
		return (this.state as any)[_receive](message);
	}

	revert(ids: EditId[]): {message: StateMessage; edit: Edit} | null {
		return (this.state as any)[_revertEdits](ids);
	}

	reverting(ids: EditId[]): Edit | null {
		return (this.state as any)[_reverting](ids);
	}

	has(id: EditId): boolean {
		return (this.state as any)[_has](id);
	}

	trim(versions?: Record<string, StateVersion>, keep?: EditId): number {
		return this.state.trim(versions, keep ? [keep] : []);
	}

	forget(id: string): void {
		this.state.forget(id);
	}

	snapshot(): StateSnapshot {
		return this.state.snapshot();
	}
}

// --- deterministic randomness ---

let seed = 1;
const rnd = () =>
	(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
const ri = (n: number) => Math.floor(rnd() * n);

// --- the reference replay ---
//
// The document for a set of edits, computed from scratch as a function of the
// set and nothing else. It shares the rules of EditableState (where an insertion
// goes among characters its author could not see) but none of its machinery:
// there is no log order to maintain, no rewinding and no windowing. Each edit
// is lifted onto the union string of exactly the edits its author had seen,
// and then carried over the others one at a time.
//
// A revert changes no characters. It makes the edits it reverts inactive,
// unless it is itself reverted, and a character is visible if the edit which
// inserted it is active and no active edit deleted it. Which edits are active
// depends on the set: an author sees the reverts it had seen.

interface Op {
	id: string;
	seen: Set<string>;
	edit?: Edit;
	revert?: string[];
}

interface Union {
	text: string;

	/** For each character, the edit which inserted it, or "" for the base. */
	owner: string[];

	/** For each character, the edits which deleted it. */
	dels: string[][];
}

interface Lifted {
	ins: S.Subseq;
	inserted: string;
	del: S.Subseq;
	deleted: string;
}

const refId = (id: EditId) => String(id[0]).padStart(6, "0") + "." + id[1];

function pick(text: string, subseq: S.Subseq, included: boolean): string {
	let result = "";
	let i = 0;
	for (const [length, isIncluded] of S.segments(subseq)) {
		if (isIncluded === included) result += text.slice(i, i + length);
		i += length;
	}
	return result;
}

function flags(subseq: S.Subseq): boolean[] {
	const result: boolean[] = [];
	for (const [length, included] of S.segments(subseq)) {
		for (let i = 0; i < length; i++) result.push(included);
	}
	return result;
}

function createReference(
	base: string,
	ops: Map<string, Op>,
): {textOf(set: Set<string>): string; problems: string[]} {
	const key = (set: Set<string>) => Array.from(set).sort().join(",");
	const unions = new Map<string, Union>();
	const forms = new Map<string, Lifted>();
	const problems: string[] = [];

	const isActiveIn = (id: string, set: Set<string>): boolean => {
		for (const other of set) {
			const op = ops.get(other)!;
			if (op.revert && op.revert.includes(id) && isActiveIn(other, set)) {
				return false;
			}
		}
		return true;
	};

	/** Which characters of the union string of `set` its document hides. */
	const hiddenOf = (union: Union, set: Set<string>): S.Subseq => {
		const hidden: S.Subseq = [];
		for (let i = 0; i < union.text.length; i++) {
			const owner = union.owner[i];
			const visible =
				(owner === "" || isActiveIn(owner, set)) &&
				!union.dels[i].some((d) => isActiveIn(d, set));
			S.pushSegment(hidden, 1, !visible);
		}
		return hidden;
	};

	const apply = (id: string, f: Lifted, union: Union): Union => {
		const removed = flags(f.del);
		const owner: string[] = [];
		const dels: string[][] = [];
		let i = 0;
		for (const isNew of flags(f.ins)) {
			if (isNew) {
				owner.push(id);
				dels.push([]);
			} else {
				owner.push(union.owner[i]);
				dels.push(removed[i] ? [...union.dels[i], id] : union.dels[i]);
				i++;
			}
		}
		return {
			text: consolidate(S.complement(f.ins), union.text, f.ins, f.inserted),
			owner,
			dels,
		};
	};

	const same = (a: Union, b: Union) =>
		a.text === b.text &&
		JSON.stringify([a.owner, a.dels.map((d) => d.slice().sort())]) ===
			JSON.stringify([b.owner, b.dels.map((d) => d.slice().sort())]);

	const unionOf = (set: Set<string>): Union => {
		const k = key(set);
		const hit = unions.get(k);
		if (hit) return hit;
		let union: Union = {
			text: base,
			owner: Array.from(base, () => ""),
			dels: Array.from(base, () => []),
		};
		const before = new Set<string>();
		for (const id of Array.from(set).sort()) {
			if (ops.get(id)!.edit) {
				const f = form(id, before);
				// Every edit must delete exactly the characters its author deleted.
				if (pick(union.text, f.del, true) !== f.deleted) {
					problems.push(`${id} deletes the wrong text`);
				}
				union = apply(id, f, union);
			}
			before.add(id);
		}
		unions.set(k, union);
		return union;
	};

	// Edit `id` against the union string of `set`, which includes all it had seen.
	function form(id: string, set: Set<string>): Lifted {
		const k = id + "|" + key(set);
		const hit = forms.get(k);
		if (hit) return hit;
		const op = ops.get(id)!;
		const have = new Set(op.seen);
		const start = unionOf(have);
		const hidden = hiddenOf(start, have);
		const [insAuthor, inserted, delAuthor, deleted] = factor(op.edit!);
		let cur: Lifted = {
			ins: S.interleave(insAuthor, hidden)[0],
			inserted,
			del: S.expand(delAuthor, hidden),
			deleted,
		};
		for (const m of Array.from(set).sort()) {
			if (op.seen.has(m)) continue;
			if (!ops.get(m)!.edit) {
				// A revert changes no characters.
				have.add(m);
				continue;
			}
			const from = unionOf(have);
			const mf = form(m, have);
			// Stepping by m must reach the union string of `have + m`, or the
			// replay would depend on the path taken.
			const stepped = apply(m, mf, from);
			const next = unionOf(new Set(have).add(m));
			if (!same(stepped, next)) {
				problems.push(`path to ${m} is not canonical`);
			}
			// The later id goes first when insertions tie at one position.
			cur = {
				...cur,
				ins: id > m
					? S.interleave(cur.ins, mf.ins)[0]
					: S.interleave(mf.ins, cur.ins)[1],
				del: S.expand(cur.del, mf.ins),
			};
			have.add(m);
		}
		forms.set(k, cur);
		return cur;
	}

	return {
		textOf(set: Set<string>): string {
			const union = unionOf(set);
			return pick(union.text, hiddenOf(union, set), false);
		},
		problems,
	};
}

// --- the simulation ---

/**
 * A random edit of `text` which inserts characters never used before. Some
 * change nothing, which replicas must handle like any other edit.
 */
function randomEdit(text: string, fresh: (n: number) => string): Edit | null {
	const builder = Edit.builder(text);
	let rem = text.length;
	let changed = false;
	for (let j = ri(3) + 1; j > 0; j--) {
		const kind = ri(3);
		if (kind === 0) {
			builder.insert(fresh(ri(2) + 1));
			changed = true;
		} else {
			const n = Math.min(ri(2) + 1, rem);
			if (!n) continue;
			if (kind === 1) {
				builder.retain(n);
			} else {
				builder.delete(n);
				changed = true;
			}
			rem -= n;
		}
	}
	return changed || rnd() < 0.3 ? builder.build() : null;
}

/**
 * Whether an edit applies to `text`: it is for a text of that length, and
 * the text it records as deleted is what is there. Inverting the edit puts
 * back its record of the deleted text, so it only returns `text` if so.
 */
function applies(edit: Edit, text: string): boolean {
	return (
		edit.parts[edit.parts.length - 1] === text.length &&
		edit.invert().apply(edit.apply(text)) === text
	);
}

/**
 * Runs replicas through random edits and deliveries and checks each against
 * the reference after every step. Returns a description of the first problem.
 *
 * With `relay`, replica 0 is a server: clients send only to it, and it
 * forwards what it integrates to each client in the order it integrated them.
 * Without it, any replica may be handed any message at any time, including
 * one whose parents have not arrived, and including repeats.
 */
function simulate(
	nReplicas: number,
	nSteps: number,
	editChance: number,
	relay: boolean,
	revertChance = 0,
): string | null {
	let nextChar = 0x4e00;
	const fresh = (n: number) => {
		let s = "";
		for (let i = 0; i < n; i++) s += String.fromCharCode(nextChar++);
		return s;
	};
	const base = fresh(ri(4));
	const replicas = Array.from(
		{length: nReplicas},
		(_, i) => new Copy(String(i), base),
	);
	const messages: StateMessage[] = [];
	const ops = new Map<string, Op>();
	const reference = createReference(base, ops);
	const inserted = new Set<string>(base);
	const deleted = new Set<string>();
	// Relay queues: what each client has yet to send up, and yet to receive.
	const up: StateMessage[][] = replicas.map(() => []);
	const down: StateMessage[][] = replicas.map(() => []);
	let reverted = false;

	const integrated = (replica: Copy) =>
		new Set(messages.filter((m) => replica.has(m.id)).map((m) => refId(m.id)));

	const check = (replica: Copy, what: string): string | null => {
		const want = reference.textOf(integrated(replica));
		if (replica.value !== want) {
			return `${what} at site ${replica.site}: got ${JSON.stringify(replica.value)}, reference has ${JSON.stringify(want)}`;
		}
		return reference.problems[0] ?? null;
	};

	const deliver = (replica: Copy, message: StateMessage): string | null => {
		const before = replica.value;
		const size = replica.size;
		// Through JSON, as a transport would send it.
		const change = replica.receive(JSON.parse(JSON.stringify(message)));
		if (
			change
				? !applies(change, before) || change.apply(before) !== replica.value
				: before !== replica.value
		) {
			return `receive at site ${replica.site} returned an edit which does not match the change`;
		}
		if (relay && replica === replicas[0] && replica.size > size) {
			for (let i = 1; i < nReplicas; i++) {
				if (String(i) !== message.id[1]) down[i].push(message);
			}
		}
		return check(replica, "after receive");
	};

	for (let step = 0; step < nSteps; step++) {
		const index = relay ? 1 + ri(nReplicas - 1) : ri(nReplicas);
		const replica = replicas[index];
		if (rnd() < editChance) {
			const text = replica.value;
			const own = messages.filter((m) => m.id[1] === replica.site);
			if (messages.length && rnd() < revertChance) {
				// Undo one or two edits: usually this replica's own, but any edit
				// can be reverted, including ones this replica has not seen.
				const from = own.length && rnd() < 0.7 ? own : messages;
				const ids = [from[ri(from.length)].id, from[ri(from.length)].id]
					.slice(0, 1 + ri(2));
				const seen = integrated(replica);
				const expected = replica.reverting(ids);
				if (replica.value !== text) {
					return "reverting changed the document";
				}
				const result = replica.revert(ids);
				if (!result) continue;
				const {message, edit} = result;
				if (!applies(edit, text) || edit.apply(text) !== replica.value) {
					return "revert returned an edit which does not match the change";
				}
				if (!expected || expected.apply(text) !== replica.value) {
					return "reverting differs from revert";
				}
				ops.set(refId(message.id), {
					id: refId(message.id),
					seen,
					revert: message.revert!.map(refId),
				});
				messages.push(message);
				up[index].push(message);
				reverted = true;
				const problem = check(replica, "after revert");
				if (problem) return problem;
				continue;
			}
			const edit = randomEdit(text, fresh);
			if (!edit) continue;
			for (const op of edit.operations()) {
				if (op.type === "insert") for (const c of op.value) inserted.add(c);
				if (op.type === "delete") for (const c of op.value) deleted.add(c);
			}
			const seen = integrated(replica);
			const message = replica.edit(edit);
			ops.set(refId(message.id), {id: refId(message.id), seen, edit});
			messages.push(message);
			up[index].push(message);
			if (replica.value !== edit.apply(text)) {
				return "a local edit was not applied as written";
			}
			const problem = check(replica, "after local edit");
			if (problem) return problem;
		} else if (relay) {
			// Move one message along one leg of the relay.
			const problem = rnd() < 0.5 && up[index].length
				? deliver(replicas[0], up[index].shift()!)
				: down[index].length ? deliver(replica, down[index].shift()!) : null;
			if (problem) return problem;
		} else if (messages.length) {
			const problem = deliver(replica, messages[ri(messages.length)]);
			if (problem) return problem;
		}
	}

	// Deliver everything which is outstanding.
	if (relay) {
		for (let i = 1; i < nReplicas; i++) {
			for (const message of up[i].splice(0)) {
				const problem = deliver(replicas[0], message);
				if (problem) return problem;
			}
		}
		for (let i = 1; i < nReplicas; i++) {
			for (const message of down[i].splice(0)) {
				const problem = deliver(replicas[i], message);
				if (problem) return problem;
			}
		}
	} else {
		for (const replica of replicas) {
			const order = messages.slice();
			for (let i = order.length - 1; i > 0; i--) {
				const j = ri(i + 1);
				[order[i], order[j]] = [order[j], order[i]];
			}
			for (const message of order) {
				const problem = deliver(replica, message);
				if (problem) return problem;
			}
		}
	}

	const final = replicas[0].value;
	for (const replica of replicas) {
		if (replica.size !== messages.length) {
			return `site ${replica.site} integrated ${replica.size} of ${messages.length} edits`;
		}
		if (replica.value !== final) return "replicas disagree after full delivery";
	}

	// No character is lost, kept after being deleted, or duplicated.
	const chars = new Set(final);
	const expected = Array.from(inserted).filter((c) => !deleted.has(c));
	if (
		!reverted &&
		(chars.size !== final.length ||
		chars.size !== expected.length ||
			!expected.every((c) => chars.has(c)))
	) {
		return "the final document has the wrong characters";
	}

	return null;
}

function runs(
	count: number,
	nReplicas: number,
	nSteps: number,
	editChance: number,
	relay = false,
	revertChance = 0,
): void {
	seed = 1;
	for (let r = 0; r < count; r++) {
		const problem = simulate(
			nReplicas,
			nSteps,
			editChance,
			relay,
			revertChance,
		);
		if (problem) Assert.unreachable(`run ${r}: ${problem}`);
	}
}

test("matches the reference: three replicas, heavy concurrency", () => {
	runs(60, 3, 24, 0.5);
});

test("matches the reference: five replicas, heavy concurrency", () => {
	runs(12, 5, 36, 0.5);
});

test("matches the reference: three replicas, mostly in sync", () => {
	runs(60, 3, 60, 0.1);
});

test("matches the reference: replicas which revert their own edits", () => {
	runs(40, 3, 30, 0.5, false, 0.3);
	runs(30, 4, 40, 0.4, true, 0.3);
});

test("matches the reference: clients around a relaying server", () => {
	runs(40, 4, 40, 0.4, true);
});

// --- the basics ---

test("a local edit returns a message with an id, parents and parts", () => {
	const replica = new Copy("a", "hello");
	const first = replica.edit(new Edit([5, "", " world", 5]));
	Assert.equal(first, {id: [1, "a"], parents: [], edit: [5, "", " world", 5]});
	const second = replica.edit(new Edit([0, "h", "H", 11]));
	Assert.equal(second, {
		id: [2, "a"],
		parents: [[1, "a"]],
		edit: [0, "h", "H", 11],
	});
	Assert.is(replica.value, "Hello world");
});

test("a local edit for the wrong length throws", () => {
	const replica = new Copy("a", "hello");
	Assert.throws(() => replica.edit(new Edit([3, "", "x", 3])), /length/);
	Assert.is(replica.value, "hello");
});

test("receive returns the edit which was applied", () => {
	const a = new Copy("a", "hello");
	const b = new Copy("b", "hello");
	const message = a.edit(new Edit([5, "", "!", 5]));
	const change = b.receive(message)!;
	Assert.equal(change.parts, [5, "", "!", 5]);
	Assert.is(b.value, "hello!");
});

test("receive ignores a message it has already integrated", () => {
	const a = new Copy("a", "hello");
	const b = new Copy("b", "hello");
	const message = a.edit(new Edit([5, "", "!", 5]));
	b.receive(message);
	Assert.is(b.receive(message), null);
	Assert.is(b.value, "hello!");
	Assert.is(b.size, 1);
});

test("a message which arrives before its parent waits for it", () => {
	const a = new Copy("a", "hello");
	const b = new Copy("b", "hello");
	const first = a.edit(new Edit([5, "", "!", 5]));
	const second = a.edit(new Edit([0, "h", "H", 6]));
	Assert.is(b.receive(second), null);
	Assert.is(b.value, "hello");
	const change = b.receive(first)!;
	Assert.is(b.value, "Hello!");
	Assert.is(change.apply("hello"), "Hello!");
	Assert.is(b.size, 2);
});

test("concurrent edits converge in either order of arrival", () => {
	const a = new Copy("a", "hello world");
	const b = new Copy("b", "hello world");
	const fromA = a.edit(new Edit([0, "hello", "goodbye", 11]));
	const fromB = b.edit(new Edit([6, "world", "there", 11]));
	a.receive(fromB);
	b.receive(fromA);
	Assert.is(a.value, "goodbye there");
	Assert.is(b.value, "goodbye there");
});

test("an insertion inside text which is concurrently deleted survives", () => {
	const a = new Copy("a", "abcd");
	const b = new Copy("b", "abcd");
	const fromA = a.edit(new Edit([2, "", "X", 4]));
	const fromB = b.edit(new Edit([1, "bc", "", 4]));
	a.receive(fromB);
	b.receive(fromA);
	Assert.is(a.value, "aXd");
	Assert.is(b.value, "aXd");
});

test("the returned edit places a character among identical ones exactly", () => {
	// Both insert "a" between the two a's. A diff of the before and after
	// text could not say which "a" is new; the returned edit does.
	const a = new Copy("a", "aa");
	const b = new Copy("b", "aa");
	const fromA = a.edit(new Edit([1, "", "a", 2]));
	const fromB = b.edit(new Edit([1, "", "a", 2]));
	// b's id is later, so b's insertion goes first.
	Assert.equal(a.receive(fromB)!.parts, [1, "", "a", 3]);
	Assert.equal(b.receive(fromA)!.parts, [2, "", "a", 3]);
	Assert.is(a.value, "aaaa");
	Assert.is(b.value, "aaaa");
});

test("three edits which transform() cannot order consistently", () => {
	// One inserts after "b", one deletes "b", one inserts before it. Once
	// "b" is gone the two insertions sit at the same position, and plain
	// transform orders them by priority instead of by where they were.
	const sites = ["a", "b", "c"].map((site) => new Copy(site, "b"));
	const messages = [
		sites[0].edit(new Edit([1, "", "A", 1])),
		sites[1].edit(new Edit([0, "b", "", 1])),
		sites[2].edit(new Edit([0, "", "C", 1])),
	];
	const orders = [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0]];
	for (const order of orders) {
		const replica = new Copy("z", "b");
		for (const i of order) replica.receive(messages[i]);
		Assert.is(replica.value, "CA");
	}
});

test("surrogate pairs stay whole when one is replaced and deleted", () => {
	const a = new Copy("a", "😀");
	const b = new Copy("b", "😀");
	const fromA = a.edit(Edit.diff("😀", "😁"));
	const fromB = b.edit(Edit.diff("😀", ""));
	a.receive(fromB);
	b.receive(fromA);
	Assert.is(a.value, "😁");
	Assert.is(b.value, "😁");
});

// --- selective undo ---

/**
 * Two replicas, with a helper which makes a local edit and queues its
 * message, and one which delivers everything queued in both directions.
 */
function connected(value: string): {
	a: Copy;
	b: Copy;
	edit(replica: Copy, edit: Edit | null): StateMessage;
	revert(replica: Copy, ids: EditId[]): StateMessage;
	sync(): void;
} {
	const a = new Copy("a", value);
	const b = new Copy("b", value);
	const outbox = new Map<Copy, StateMessage[]>([[a, []], [b, []]]);
	return {
		a,
		b,
		edit(replica: Copy, edit: Edit | null): StateMessage {
			Assert.ok(edit, "expected an edit");
			const message = replica.edit(edit!);
			outbox.get(replica)!.push(message);
			return message;
		},
		revert(replica: Copy, ids: EditId[]): StateMessage {
			const result = replica.revert(ids);
			Assert.ok(result, "expected something to revert");
			outbox.get(replica)!.push(result!.message);
			return result!.message;
		},
		sync() {
			for (const message of outbox.get(a)!.splice(0)) b.receive(message);
			for (const message of outbox.get(b)!.splice(0)) a.receive(message);
		},
	};
}

test("revert undoes an insertion after a remote edit before it", () => {
	const {a, b, sync, edit, revert} = connected("hello");
	const typed = edit(a, new Edit([5, "", " world", 5]));
	sync();
	edit(b, new Edit([0, "", ">> ", 11]));
	sync();
	Assert.is(a.value, ">> hello world");
	revert(a, [typed.id]);
	sync();
	Assert.is(a.value, ">> hello");
	Assert.is(b.value, ">> hello");
});

test("revert restores deleted text where it was", () => {
	const {a, b, sync, edit, revert} = connected("abcdef");
	const removed = edit(a, new Edit([2, "cd", "", 6]));
	sync();
	edit(b, new Edit([0, "", "X", 4, "", "Y", 4]));
	sync();
	Assert.is(a.value, "XabefY");
	revert(a, [removed.id]);
	sync();
	Assert.is(a.value, "XabcdefY");
	Assert.is(b.value, "XabcdefY");
});

test("revert does not restore text which another edit also deleted", () => {
	const {a, b, sync, edit, revert} = connected("abcdef");
	const removed = edit(a, new Edit([2, "cd", "", 6]));
	edit(b, new Edit([1, "bc", "", 6]));
	sync();
	Assert.is(a.value, "aef");
	revert(a, [removed.id]);
	sync();
	Assert.is(a.value, "adef");
	Assert.is(b.value, "adef");
});

test("revert leaves text which others typed inside a deleted range", () => {
	const {a, b, sync, edit, revert} = connected("abcd");
	const typed = edit(a, new Edit([2, "", "XYZ", 4]));
	sync();
	edit(b, new Edit([3, "", "-", 7]));
	sync();
	Assert.is(a.value, "abX-YZcd");
	revert(a, [typed.id]);
	sync();
	Assert.is(a.value, "ab-cd");
	Assert.is(b.value, "ab-cd");
});

test("revert of several edits takes back text which one typed and another deleted", () => {
	const {a, edit, revert} = connected("xy");
	const first = edit(a, new Edit([1, "", "ab", 2]));
	const second = edit(a, new Edit([1, "a", "", 4]));
	Assert.is(a.value, "xby");
	revert(a, [first.id, second.id]);
	Assert.is(a.value, "xy");
});

test("revert of the revert redoes, and so on", () => {
	const {a, b, sync, edit, revert} = connected("hello");
	const typed = edit(a, new Edit([5, "", " world", 5]));
	edit(b, new Edit([0, "h", "H", 5]));
	sync();
	const undo = revert(a, [typed.id]);
	sync();
	Assert.is(b.value, "Hello");
	const redo = revert(a, [undo.id]);
	sync();
	Assert.is(b.value, "Hello world");
	revert(a, [redo.id]);
	sync();
	Assert.is(a.value, "Hello");
	Assert.is(b.value, "Hello");
});

test("revert returns null when there is nothing left to undo", () => {
	const {a, b, sync, edit} = connected("abc");
	const typed = edit(a, new Edit([3, "", "d", 3]));
	sync();
	edit(b, new Edit([3, "d", "", 4]));
	sync();
	Assert.is(a.revert([typed.id]), null);
	Assert.is(a.revert([[99, "z"]]), null);
});

test("revert of the latest edit with nothing concurrent is its inverse", () => {
	seed = 5;
	let next = 0x4e00;
	const fresh = (n: number) => {
		let t = "";
		for (let i = 0; i < n; i++) t += String.fromCharCode(next++);
		return t;
	};
	for (let r = 0; r < 300; r++) {
		const replica = new Copy("a", fresh(ri(5)));
		let last: StateMessage | null = null;
		let before = replica.value;
		for (let i = 0; i < 4; i++) {
			const edit = randomEdit(replica.value, fresh);
			if (!edit) continue;
			before = replica.value;
			last = replica.edit(edit);
		}
		if (!last) continue;
		replica.revert([last.id]);
		Assert.is(replica.value, before);
	}
});

// --- two people typing at the same place ---

function typing(type: (replica: Copy, text: string) => StateMessage[]): string {
	const a = new Copy("a", "[]");
	const b = new Copy("b", "[]");
	const fromA = type(a, "abc");
	const fromB = type(b, "xyz");
	for (const message of fromB) a.receive(message);
	for (const message of fromA) b.receive(message);
	Assert.is(a.value, b.value);
	return a.value;
}

test("typing forward at the same place keeps each run together", () => {
	const value = typing((replica, text) =>
		Array.from(text, (c, i) =>
			replica.edit(new Edit([1 + i, "", c, replica.value.length])),
		),
	);
	Assert.is(value, "[xyzabc]");
});

test("one edit each at the same place keeps each edit together", () => {
	const value = typing((replica, text) => [
		replica.edit(new Edit([1, "", text, replica.value.length])),
	]);
	Assert.is(value, "[xyzabc]");
});

test("KNOWN GAP: typing backward at the same place interleaves", () => {
	// Each character is inserted before the previous one. An insertion stays
	// next to its left neighbour, which here is "[" for every character, so
	// the two runs are woven together. Keeping them apart needs the right
	// neighbour to be taken into account as well.
	const value = typing((replica, text) =>
		Array.from(text, (c) =>
			replica.edit(new Edit([1, "", c, replica.value.length])),
		),
	);
	Assert.is(value, "[zcybxa]");
});

// --- trimming and snapshots ---

/**
 * Runs two networks side by side with the same edits and deliveries. In one,
 * replicas report their versions now and then, trim with the reports they
 * have, which may be out of date, and new replicas join from snapshots. The
 * other keeps everything. Trimming must change nothing that can be seen.
 * Returns a description of the first problem and the number of edits trimmed.
 */
/**
 * Whether two messages carry the same edit. A replica which started from a
 * trimmed base may name more parents, which imply nothing more.
 */
function sameMessage(
	a: StateMessage | undefined,
	b: StateMessage | undefined,
): boolean {
	const essence = (m: StateMessage | undefined) =>
		m && JSON.stringify([m.id, m.edit, m.revert]);
	return essence(a) === essence(b);
}

function simulateTrim(
	nReplicas: number,
	nSteps: number,
	nJoins: number,
): [problem: string | null, trimmed: number] {
	let next = 0x4e00;
	const fresh = (n: number) => {
		let t = "";
		for (let i = 0; i < n; i++) t += String.fromCharCode(next++);
		return t;
	};
	const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
	const start = fresh(ri(6));
	const trimming: Copy[] = [];
	const keeping: Copy[] = [];
	const reports: StateVersion[] = [];
	// The step of each replica's latest trim, and when each message was made.
	const lastTrim: number[] = [];
	const madeAt = new Map<StateMessage, number>();
	const messages: StateMessage[] = [];
	for (let i = 0; i < nReplicas; i++) {
		trimming.push(new Copy(String(i), start));
		keeping.push(new Copy(String(i), start));
		reports.push({});
		lastTrim.push(-1);
	}

	let trimmed = 0;
	let joins = 0;
	const compare = (where: string): string | null => {
		for (let i = 0; i < trimming.length; i++) {
			if (trimming[i].value !== keeping[i].value) {
				return `site ${i} differs from the replica which keeps everything ${where}`;
			}
		}
		return null;
	};

	for (let step = 0; step < nSteps; step++) {
		const i = ri(trimming.length);
		const roll = rnd();
		if (roll < 0.35) {
			const text = trimming[i].value;
			const recent = messages.filter((m) => madeAt.get(m)! > lastTrim[i]);
			if (recent.length && rnd() < 0.2) {
				const ids = [recent[ri(recent.length)].id];
				const result = trimming[i].revert(ids);
				const other = keeping[i].revert(ids);
				if (
					JSON.stringify(result?.edit) !== JSON.stringify(other?.edit) ||
					!sameMessage(result?.message, other?.message)
				) {
					return [
						"revert differs from the replica which keeps everything",
						trimmed,
					];
				}
				if (result) {
					messages.push(result.message);
					madeAt.set(result.message, step);
				}
				continue;
			}
			const edit = randomEdit(text, fresh);
			if (!edit) continue;
			const message = trimming[i].edit(edit);
			if (!sameMessage(message, keeping[i].edit(edit))) {
				return ["a local edit made a different message", trimmed];
			}
			messages.push(message);
			madeAt.set(message, step);
		} else if (roll < 0.7 || (roll < 0.75 && step % 3)) {
			if (!messages.length) continue;
			const message = messages[ri(messages.length)];
			const a = trimming[i].receive(clone(message));
			const b = keeping[i].receive(clone(message));
			if (JSON.stringify(a?.parts) !== JSON.stringify(b?.parts)) {
				return ["receive returned a different edit", trimmed];
			}
		} else if (roll < 0.75) {
			// Catch up on everything; now and then, everyone does.
			const quiet = rnd() < 0.15;
			for (let j = 0; j < trimming.length; j++) {
				if (j !== i && !quiet) continue;
				for (const message of messages) {
					trimming[j].receive(clone(message));
					keeping[j].receive(clone(message));
				}
			}
		} else if (roll < 0.87) {
			reports[i] = trimming[i].version;
		} else if (roll < 0.97) {
			const others: Record<string, StateVersion> = {};
			reports.forEach((report, j) => {
				if (j !== i) others[String(j)] = report;
			});
			const size = trimming[i].size;
			// Nothing which some replica may still revert can go, nor what a
			// revert it may revert reverts in turn.
			const byKey = new Map(messages.map((m) => [refId(m.id), m]));
			const reach = Math.min(...lastTrim);
			let keep: EditId | undefined;
			// Reverts still on their way to some replica count too: each report
			// would carry how far back its replica could still revert, as of
			// the edits it covers.
			const stack = messages.filter(
				(m) =>
					madeAt.get(m)! > reach ||
					(m.revert && trimming.some((other) => !other.has(m.id))),
			);
			const visited = new Set<StateMessage>();
			while (stack.length) {
				const m = stack.pop()!;
				if (visited.has(m)) continue;
				visited.add(m);
				if (!keep || refId(m.id) < refId(keep)) keep = m.id;
				for (const id of m.revert ?? []) {
					const target = byKey.get(refId(id));
					if (target) stack.push(target);
				}
			}
			const count = trimming[i].trim(others, keep);
			if (trimming[i].size !== size - count) {
				return ["trim returned the wrong count", trimmed];
			}
			trimmed += count;
			lastTrim[i] = step;
		} else if (joins < nJoins) {
			const site = String(trimming.length);
			trimming.push(Copy.from(site, clone(trimming[i].snapshot())));
			keeping.push(Copy.from(site, clone(keeping[i].snapshot())));
			reports.push(trimming[trimming.length - 1].version);
			lastTrim.push(lastTrim[i]);
			joins++;
		}

		const problem = compare(`at step ${step}`);
		if (problem) return [problem, trimmed];
	}

	for (let i = 0; i < trimming.length; i++) {
		for (const message of messages.slice().reverse()) {
			trimming[i].receive(clone(message));
			keeping[i].receive(clone(message));
		}
	}

	const problem = compare("after full delivery");
	if (problem) return [problem, trimmed];
	for (const replica of trimming) {
		if (replica.value !== trimming[0].value) {
			return ["replicas disagree after full delivery", trimmed];
		}
	}

	return [null, trimmed];
}

test("trimming and joining from snapshots change nothing", () => {
	seed = 7;
	let total = 0;
	for (let r = 0; r < 150; r++) {
		const [problem, trimmed] = simulateTrim(2 + ri(3), 200, ri(3));
		if (problem) Assert.unreachable(`run ${r}: ${problem}`);
		total += trimmed;
	}
	// Edits which some replica could still revert, and reverts of them, stay.
	Assert.ok(total > 400, `only ${total} edits were trimmed`);
});

test("trim discards what every replica has, up to a checkpoint", () => {
	const {a, b, sync, edit} = connected("hello");
	const first = edit(a, new Edit([5, "", "!", 5]));
	edit(b, new Edit([0, "h", "H", 5]));
	sync();
	Assert.is(a.trim(), 0, "b's edit had not seen a's");
	Assert.is(a.trim({b: {}}), 0);
	Assert.is(a.trim({b: b.version}), 2);
	Assert.equal(a.trimmed, {a: 1, b: 1});
	Assert.is(a.size, 0);
	Assert.ok(a.has(first.id));
	Assert.is(a.revert([first.id]), null);
	// A report of an edit this replica has not integrated stops trimming.
	const late = edit(b, new Edit([6, "", "?", 6]));
	Assert.is(b.trim({a: a.version}), 2);
	Assert.is(a.trim({b: b.version}), 0);
	a.receive(late);
	Assert.is(a.trim(), 1, "b's latest edit had seen everything");
	Assert.is(a.value, "Hello!?");
});

test("forget stops waiting for a replica which has left", () => {
	const a = new Copy("a", "abc");
	const b = new Copy("b", "abc");
	const c = new Copy("c", "abc");
	// c makes one edit, which everyone gets, and then leaves.
	const fromC = c.edit(new Edit([3, "", "!", 3]));
	a.receive(fromC);
	b.receive(fromC);
	const fromA = a.edit(new Edit([0, "", ">", 4]));
	b.receive(fromA);
	Assert.is(a.trim({b: b.version}), 1, "c had not seen a's edit");
	a.forget("c");
	Assert.is(a.trim({b: b.version}), 1);
	Assert.is(a.size, 0);
	Assert.is(a.value, ">abc!");
});

test("a replica which joins from a snapshot takes part like any other", () => {
	const {a, b, sync, edit} = connected("hello");
	edit(a, new Edit([5, "", " world", 5]));
	sync();
	a.trim({b: b.version});
	const c = Copy.from("c", JSON.parse(JSON.stringify(a.snapshot())));
	Assert.is(c.value, "hello world");
	const fromC = c.edit(new Edit([0, "h", "H", 11]));
	const fromB = b.edit(new Edit([11, "", "!", 11]));
	a.receive(fromC);
	b.receive(fromC);
	c.receive(fromB);
	a.receive(fromB);
	Assert.is(a.value, "Hello world!");
	Assert.is(b.value, "Hello world!");
	Assert.is(c.value, "Hello world!");
});

test("a snapshot is a base and the messages since, the same for each replica", () => {
	const {a, b, sync, edit, revert} = connected("hello");
	const typed = edit(a, new Edit([5, "", " world", 5]));
	edit(b, new Edit([0, "h", "H", 5]));
	sync();
	revert(a, [typed.id]);
	sync();
	edit(b, new Edit([5, "", "!", 5]));
	sync();
	// Untrimmed, the base is the starting document.
	const before = a.snapshot();
	Assert.is(before.base, "hello");
	Assert.equal(before.trimmed, {});
	Assert.is(before.messages.length, 4);
	// Trimmed to the same version, two replicas have the same base.
	a.trim({b: b.version});
	b.trim({a: a.version});
	const [sa, sb] = [a.snapshot(), b.snapshot()];
	Assert.equal(sa.trimmed, sb.trimmed);
	Assert.is(sa.base, sb.base);
	// Restoring replays the messages onto the base.
	for (const snapshot of [before, sa, sb]) {
		const c = Copy.from("c", JSON.parse(JSON.stringify(snapshot)));
		Assert.is(c.value, a.value);
	}
});

test("a site which falls far behind catches up", () => {
	// Folding treats a site which is far behind as having seen everything;
	// when its edits arrive, the replica rebuilds from a checkpoint.
	seed = 11;
	let next = 0x4e00;
	const fresh = (n: number) => {
		let t = "";
		for (let i = 0; i < n; i++) t += String.fromCharCode(next++);
		return t;
	};
	const start = fresh(5);
	const replicas = ["a", "b", "c"].map((site) => new Copy(site, start));
	const inserted = new Set<string>();
	const deleted = new Set<string>();
	const fromC: StateMessage[] = [];
	const toC: StateMessage[] = [];
	for (let step = 0; step < 400; step++) {
		const [a, b, c] = replicas;
		const typist = step % 2 ? a : b;
		const edit = randomEdit(typist.value, fresh);
		if (edit) {
			for (const op of edit.operations()) {
				if (op.type === "insert") for (const ch of op.value) inserted.add(ch);
				if (op.type === "delete") for (const ch of op.value) deleted.add(ch);
			}
			const message = typist.edit(edit);
			(typist === a ? b : a).receive(message);
			toC.push(message);
		}
		if (step % 40 === 0) {
			const edit = randomEdit(c.value, fresh);
			if (edit) {
				for (const op of edit.operations()) {
					if (op.type === "insert") for (const ch of op.value) inserted.add(ch);
					if (op.type === "delete") for (const ch of op.value) deleted.add(ch);
				}
				fromC.push(c.edit(edit));
			}
		}
	}
	const [a, b, c] = replicas;
	for (const message of fromC.slice().reverse()) {
		a.receive(message);
		b.receive(message);
	}
	for (const message of toC.slice().reverse()) c.receive(message);
	Assert.is(a.value, b.value);
	Assert.is(c.value, a.value);
	const chars = new Set(a.value);
	const expected = Array.from(inserted).filter((ch) => !deleted.has(ch));
	Assert.ok(expected.every((ch) => chars.has(ch)), "a character was lost");
	Assert.is(a.value.length - 5 <= expected.length, true);
});

test("concurrent edits which change nothing in an empty document", () => {
	const a = new Copy("a");
	const b = new Copy("b");
	const m1 = a.edit(new Edit([0]));
	const m2 = b.edit(new Edit([0]));
	Assert.is(a.receive(m2)?.apply(""), "");
	Assert.is(b.receive(m1)?.apply(""), "");
	Assert.is(a.revert([m1.id]), null);
	Assert.is(a.value, "");
	Assert.is(b.value, "");
});

test.run();
