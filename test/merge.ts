import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {Edit} from "../src/edit";
import {
	addEdit,
	countEdits,
	createLog,
	forgetCopy,
	hasEdit,
	joinLog,
	messagesSince,
	readValue,
	receiveMessage,
	revertEdits,
	reverting,
	snapshotLog,
	trimLog,
} from "../src/internal/merge";
import type {Log, StateSnapshot} from "../src/internal/merge";
import {TrimmedError} from "../src/internal/message";
import type {EditId, StateMessage, StateVersion} from "../src/internal/message";

const test = suite("Merging");

/**
 * A copy of the document as its log alone: edits as written, without
 * history, and reverts of any edits, which undo alone could not reach.
 */
class Copy {
	readonly log: Log;

	constructor(id: string, value = "", snapshot?: StateSnapshot) {
		this.log = snapshot ? joinLog(id, snapshot) : createLog(id, value);
	}

	get site(): string {
		return this.log.id;
	}

	get value(): string {
		return readValue(this.log);
	}

	get size(): number {
		return countEdits(this.log);
	}

	get version(): StateVersion {
		return Object.fromEntries(this.log.version);
	}

	get trimmed(): StateVersion {
		return Object.fromEntries(this.log.trimmed);
	}

	static from(id: string, snapshot: StateSnapshot): Copy {
		return new Copy(id, "", snapshot);
	}

	edit(edit: Edit): StateMessage {
		return addEdit(this.log, edit);
	}

	receive(message: StateMessage): Edit | null {
		return receiveMessage(this.log, message);
	}

	revert(ids: EditId[]): {message: StateMessage; edit: Edit} | null {
		return revertEdits(this.log, ids);
	}

	reverting(ids: EditId[]): Edit | null {
		return reverting(this.log, ids);
	}

	has(id: EditId): boolean {
		return hasEdit(this.log, id);
	}

	trim(versions: Record<string, StateVersion> = {}, keep?: EditId): number {
		return trimLog(this.log, versions, keep);
	}

	forget(id: string): void {
		forgetCopy(this.log, id);
	}

	snapshot(): StateSnapshot {
		return snapshotLog(this.log);
	}
}

// --- deterministic randomness ---

let seed = 1;
const rnd = () =>
	(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
const ri = (n: number) => Math.floor(rnd() * n);

// --- the reference ---
//
// The document for a set of edits, computed from scratch as a function of the
// set and nothing else. It shares the rules of the log but none of its
// machinery: no log order to maintain, no rewinding, no folding, and a tree of
// characters where the log scans a list.
//
// The tree is the one of FugueMax (Weidner and Kleppmann, "The Art of the
// Fugue"). Every character ever inserted is a node, deleted ones included, and
// the union string is the tree read from left to right. A character typed
// between two others hangs from the one on its left, on its right side, or if
// that one already had something there, from the one on its right, on its left
// side. Characters which hang from the same side of the same node are ordered
// by id, the latest first, but those on a right side go by what was on their
// right first, the furthest first.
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

interface Node {
	char: string;

	/** The edit which inserted the character, or "" for the base. */
	owner: string;

	/** The edits which deleted it. */
	dels: string[];

	/** What was on its right when it was typed, or null for the end. */
	right: Node | null;
	lefts: Node[];
	rights: Node[];
}

const refId = (id: EditId) => String(id[0]).padStart(6, "0") + "." + id[1];

function createReference(
	base: string,
	ops: Map<string, Op>,
): {textOf(set: Set<string>): string; problems: string[]} {
	const texts = new Map<string, string>();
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

	const isVisibleIn = (node: Node, set: Set<string>): boolean =>
		(node.owner === "" || isActiveIn(node.owner, set)) &&
		!node.dels.some((id) => set.has(id) && isActiveIn(id, set));

	const createNode =
		(char: string, owner: string, right: Node | null): Node => ({
			char,
			owner,
			dels: [],
			right,
			lefts: [],
			rights: [],
		});

	/** The nodes under `root`, from left to right. */
	const read = (root: Node): Node[] => {
		const result: Node[] = [];
		const visit = (node: Node): void => {
			node.lefts.forEach(visit);
			if (node !== root) result.push(node);
			node.rights.forEach(visit);
		};
		visit(root);
		return result;
	};

	const insert = (root: Node, left: Node, text: string, op: Op): Node => {
		const known = (node: Node) => node.owner === "" || op.seen.has(node.owner);
		for (const char of text) {
			const order = read(root);
			const place = (node: Node | null) =>
				node ? order.indexOf(node) : order.length;
			const own = (node: Node) => known(node) || node.owner === op.id;
			const right = order.slice(place(left) + 1).find(own) ?? null;
			const node = createNode(char, op.id, right);
			if (left.rights.some(own)) {
				right!.lefts.push(node);
				right!.lefts.sort((a, b) => (a.owner > b.owner ? -1 : 1));
			} else {
				left.rights.push(node);
				left.rights.sort((a, b) =>
					place(b.right) - place(a.right) || (a.owner > b.owner ? -1 : 1));
			}
			left = node;
		}
		return left;
	};

	const build = (set: Set<string>): string => {
		const root = createNode("", "", null);
		let last = root;
		for (const char of base) {
			const node = createNode(char, "", null);
			last.rights.push(node);
			last = node;
		}
		// In order of id, each edit comes after all that its author had seen.
		for (const id of Array.from(set).sort()) {
			const op = ops.get(id)!;
			if (!op.edit) continue;
			const text = read(root).filter(
				(node) =>
					(node.owner === "" || op.seen.has(node.owner)) &&
					isVisibleIn(node, op.seen),
			);
			for (const part of op.edit.operations()) {
				if (part.type === "delete") {
					const nodes = text.slice(part.start, part.end);
					if (nodes.map((node) => node.char).join("") !== part.value) {
						problems.push(`${id} deletes the wrong text`);
					}
					for (const node of nodes) node.dels.push(id);
				}
			}
			let at = 0;
			for (const part of op.edit.operations()) {
				if (part.type === "insert") {
					insert(root, at ? text[at - 1] : root, part.value, op);
				} else {
					at = part.end;
				}
			}
		}
		return read(root)
			.filter((node) => isVisibleIn(node, set))
			.map((node) => node.char)
			.join("");
	};

	return {
		textOf(set: Set<string>): string {
			const key = Array.from(set).sort().join(",");
			let text = texts.get(key);
			if (text === undefined) texts.set(key, (text = build(set)));
			return text;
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

/**
 * Runs copies whose people type as people do: a few characters at a time,
 * forward from a cursor, which now and then steps back in front of what they
 * just typed, or goes to one of a few places everyone uses. Returns a
 * description of the first difference from the reference.
 */
function simulateTyping(nCopies: number, nSteps: number): string | null {
	const base = "[]";
	const copies = Array.from(
		{length: nCopies},
		(_, i) => new Copy(String(i), base),
	);
	const ops = new Map<string, Op>();
	const reference = createReference(base, ops);
	const messages: StateMessage[] = [];
	const cursors = copies.map(() => 1);
	const had = copies.map(() => new Set<string>());
	let next = 0x4e00;
	const receive = (i: number, message: StateMessage) => {
		copies[i].receive(message);
		for (const m of messages) {
			if (copies[i].has(m.id)) had[i].add(refId(m.id));
		}
	};
	const check = (i: number): string | null => {
		const want = reference.textOf(had[i]);
		return copies[i].value === want
			? reference.problems[0] ?? null
			: `site ${i}: got ${copies[i].value}, reference has ${want}`;
	};
	for (let step = 0; step < nSteps; step++) {
		const i = ri(nCopies);
		const copy = copies[i];
		if (rnd() < 0.3 && messages.length) {
			for (let n = ri(6); n >= 0; n--) {
				receive(i, messages[ri(messages.length)]);
			}
		} else {
			const start = rnd() < 0.3 ? 1 : cursors[i];
			let at = Math.min(start, copy.value.length);
			for (let n = ri(5); n >= 0; n--) {
				const {length} = copy.value;
				const seen = new Set(had[i]);
				const edit = at > 0 && rnd() < 0.15
					? new Edit([at - 1, copy.value[at - 1], "", length])
					: new Edit([at, "", String.fromCharCode(next++), length]);
				at += edit.parts[2] ? 1 : -1;
				const message = copy.edit(edit);
				messages.push(message);
				ops.set(refId(message.id), {id: refId(message.id), seen, edit});
				had[i].add(refId(message.id));
			}
			// In front of what was just typed, or behind it.
			cursors[i] = rnd() < 0.5 ? start : at;
		}
		const problem = check(i);
		if (problem) return problem;
	}
	for (let i = 0; i < nCopies; i++) {
		for (const message of messages) receive(i, message);
		const problem = check(i);
		if (problem) return problem;
	}
	return null;
}

test("matches the reference: people typing at the same places", () => {
	seed = 1;
	for (let r = 0; r < 60; r++) {
		const problem = simulateTyping(2 + ri(3), 20);
		if (problem) Assert.unreachable(`run ${r}: ${problem}`);
	}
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

test("typing backward at the same place keeps each run together", () => {
	const value = typing((replica, text) =>
		Array.from(text, (c) =>
			replica.edit(new Edit([1, "", c, replica.value.length])),
		),
	);
	Assert.is(value, "[zyxcba]");
});

/**
 * What two people get who each type `steps` a character at a time, before
 * either sees what the other did.
 */
function together(
	value: string,
	...steps: Array<Array<[at: number, text: string]>>
): string {
	const copies = [new Copy("a", value), new Copy("b", value)];
	const sent = copies.map((copy, i) =>
		steps[i].flatMap(([at, text]) =>
			Array.from(text, (char, j) =>
				copy.edit(new Edit([at + j, "", char, copy.value.length])),
			),
		),
	);
	for (const message of sent[1]) copies[0].receive(message);
	for (const message of sent[0]) copies[1].receive(message);
	Assert.is(copies[0].value, copies[1].value);
	return copies[0].value;
}

test("lines opened above the same line stay whole", () => {
	// Enter at the start of the line, up, and type: the line break goes in
	// first, and the text in front of it.
	Assert.is(
		together(
			"list:\nbread\n",
			[[6, "\n"], [6, "milk"]],
			[[6, "\n"], [6, "eggs"]],
		),
		"list:\neggs\nmilk\nbread\n",
	);
	// One opens a line that way, and the other types it and then Enter.
	Assert.is(
		together("bread\n", [[0, "milk\n"]], [[0, "\n"], [0, "eggs"]]),
		"eggs\nmilk\nbread\n",
	);
});

test("a title put above a body stays with it", () => {
	Assert.is(
		together(
			"",
			[[0, "\n"], [0, "Body A"], [0, "\n"], [0, "Title A"]],
			[[0, "\n"], [0, "Body B"], [0, "\n"], [0, "Title B"]],
		),
		"Title B\nBody B\nTitle A\nBody A\n",
	);
});

test("items added to the top of a list stay in each person's order", () => {
	Assert.is(
		together(
			"bread\n",
			[[0, "milk\n"], [0, "tea\n"]],
			[[0, "eggs\n"], [0, "jam\n"]],
		),
		"jam\neggs\ntea\nmilk\nbread\n",
	);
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

test("a message which needs trimmed edits throws, and changes nothing", () => {
	const a = new Copy("a", "ab");
	const b = new Copy("b", "ab");
	const first = a.edit(new Edit([2, "", "1", 2]));
	const second = a.edit(new Edit([3, "", "2", 3]));
	b.receive(first);
	b.receive(second);
	// Made before `b` had seen either.
	const old = new Copy("c", "ab").edit(new Edit([0, "", "c", 2]));
	const undo = new Copy("d", "ab");
	undo.receive(first);
	undo.receive(second);
	const revert = undo.revert([first.id])!.message;
	const next = undo.edit(new Edit([0, "", "d", 3]));
	const fresh = a.edit(new Edit([0, "", "a", 4]));
	b.forget("a");
	Assert.is(b.trim(), 2);
	Assert.throws(() => b.receive(old), (err: Error) => err instanceof
		TrimmedError);
	Assert.throws(() => b.receive(revert), (err: Error) => err instanceof
		TrimmedError);
	Assert.is(b.value, "ab12");
	Assert.is(b.receive(next), null);

	// The same goes for a copy which joins from what is left, which also takes
	// one which had seen it all.
	const joined = Copy.from("e", b.snapshot());
	Assert.equal(b.snapshot().heads, [[2, "a"]]);
	Assert.throws(() => joined.receive(old), (err: Error) => err instanceof
		TrimmedError);
	joined.receive(fresh);
	Assert.is(joined.value, "aab12");
});

const BAD_MESSAGES: Array<[name: string, message: unknown]> = [
	["no shape", {}],
	["no edit and no revert", {id: [1, "z"], parents: []}],
	["an edit and a revert", {id: [1, "z"], parents: [], edit: [4], revert: []}],
	["bad parents", {id: [1, "z"], parents: [null], edit: [4]}],
	["parts of no edit", {id: [1, "z"], parents: [], edit: [4, "", "x"]}],
	["a place between", {id: [1, "z"], parents: [], edit: [1.5, "", "x", 4]}],
	["a longer document", {id: [1, "z"], parents: [], edit: [10, "", "x", 10]}],
	["a shorter document", {id: [1, "z"], parents: [], edit: [1, "", "x", 1]}],
	["other text", {id: [1, "z"], parents: [], edit: [0, "zz", "", 4]}],
	["a revert of itself", {id: [1, "z"], parents: [], revert: [[1, "z"]]}],
	[
		"a longer document than its parent's",
		{id: [2, "z"], parents: [[1, "a"]], edit: [6, "", "x", 6]},
	],
	[
		"other text than its parent's",
		{id: [2, "z"], parents: [[1, "a"]], edit: [4, "b", "", 5]},
	],
	[
		"a revert of what it had not seen",
		{id: [2, "z"], parents: [[1, "b"]], revert: [[1, "a"]]},
	],
];

test("a message which no copy could have made changes nothing", () => {
	const a = new Copy("a", "abcd");
	const b = new Copy("b", "abcd");
	const c = new Copy("c", "abcd");
	const first = a.edit(new Edit([4, "", "!", 4]));
	const second = b.edit(new Edit([0, "a", "A", 4]));
	c.receive(first);
	c.receive(second);
	const before = JSON.stringify([c.value, c.version, c.snapshot()]);
	for (const [name, message] of BAD_MESSAGES) {
		// It is no duplicate the second time, as it never counted.
		for (let i = 0; i < 2; i++) {
			Assert.throws(() => c.receive(message as StateMessage), undefined, name);
		}

		const after = JSON.stringify([c.value, c.version, c.snapshot()]);
		Assert.is(after, before, name);
	}

	// Its copy can still send a good one by the same name.
	const good: StateMessage = {id: [1, "z"], parents: [], edit: [1, "b", "", 4]};
	Assert.ok(c.receive(good));
	Assert.is(c.value, "Acd!");
	const d = new Copy("d", "abcd");
	for (const message of [good, second, first]) {
		d.receive(message);
	}

	Assert.is(d.value, c.value);
});

test("a bad edit is told from a good one however old it is", () => {
	const a = new Copy("a", "abcd");
	const away = new Copy("b", "abcd");
	for (let i = 0; i < 3000; i++) {
		a.edit(new Edit([4 + i, "", "x", 4 + i]));
	}

	Assert.ok(a.log.packed.length);
	const {value} = a;
	for (const edit of [[0, "", "y", 5], [0, "b", "", 4]]) {
		Assert.throws(() => a.receive({id: [1, "c"], parents: [], edit}));
		Assert.is(a.value, value);
	}

	Assert.ok(a.receive(away.edit(new Edit([1, "bc", "", 4]))));
	Assert.is(a.value, value.replace("bc", ""));
	const joined = Copy.from("d", a.snapshot());
	Assert.is(joined.value, a.value);
});

test("a local edit which deletes other text throws", () => {
	const a = new Copy("a", "abc");
	Assert.throws(() => a.edit(new Edit([0, "x", "", 3])), /does not fit/);
	Assert.is(a.value, "abc");
	Assert.equal(a.version, {});
});

test("a copy from a trimmed snapshot waits for those it knows from it", () => {
	const a = new Copy("a");
	a.edit(new Edit([0, "", "hello", 0]));
	Assert.is(a.trim(), 1);
	const b = Copy.from("b", a.snapshot());
	const c = Copy.from("c", a.snapshot());
	b.edit(new Edit([5, "", "!", 5]));
	Assert.is(b.trim(), 0, "a may not have seen it");
	const late = a.edit(new Edit([0, "", "X", 5]));
	Assert.ok(b.receive(late));
	Assert.is(b.value, "Xhello!");
	Assert.is(b.trim({a: b.version}), 2);

	c.edit(new Edit([5, "", "?", 5]));
	c.forget("a");
	Assert.is(c.trim(), 1, "nobody is left to wait for");
});

test("a copy can have any name", () => {
	const names = ["constructor", "toString", "__proto__", "hasOwnProperty"];
	const copies = names.map((name) => new Copy(name));
	const messages = copies.map((copy) => copy.edit(new Edit([0, "", "x", 0])));
	const all = new Copy("valueOf");
	for (const message of messages) {
		all.receive(message);
	}

	Assert.is(messagesSince(all.log, {}).length, names.length);
	Assert.is(messagesSince(all.log, all.version).length, 0);
	Assert.is(all.trim(), 0);
	Assert.is(all.trim(JSON.parse("{}")), 0);
	const versions = Object.fromEntries(names.map((name) => [name, all.version]));
	Assert.is(all.trim(versions), names.length);
	Assert.throws(() => messagesSince(all.log, {}), /trimmed/);
	Assert.is(Copy.from("e", all.snapshot()).value, "xxxx");
});

test("a long log is packed, and unpacked for what reaches back into it", () => {
	const base = "0123456789";
	const a = new Copy("a", base);
	const b = new Copy("b", base);
	const away = new Copy("c", base);
	const messages: StateMessage[] = [];
	const type = (copy: Copy, other: Copy, count: number): void => {
		for (let i = 0; i < count; i++) {
			const {length} = copy.value;
			const message = copy.edit(new Edit([length, "", String(i % 10), length]));
			messages.push(message);
			other.receive(message);
		}
	};

	type(a, b, 5000);
	Assert.ok(a.log.packed.length > 1);
	Assert.ok(a.log.entries.length < 3000);
	Assert.is(a.size, 5000);

	// A revert of something recent rebuilds the end of the log alone.
	const {length: packed} = a.log.packed;
	const recent = a.revert([messages[messages.length - 200].id])!.message;
	messages.push(recent);
	b.receive(recent);
	Assert.is(a.log.packed.length, packed);

	// These were made without seeing any of it.
	const late = [
		away.edit(new Edit([5, "", "late", 10])),
		away.edit(new Edit([12, "89", "", 14])),
	];
	for (const message of late) {
		a.receive(message);
		b.receive(message);
	}

	// Until it is known to have seen the rest, all of it might be needed.
	for (const message of messages) {
		away.receive(message);
	}
	const back = away.edit(new Edit([0, "", "back", away.value.length]));
	a.receive(back);
	b.receive(back);
	Assert.is(away.value, a.value);

	const first = a.revert([messages[0].id, messages[2500].id])!.message;
	b.receive(first);
	away.receive(first);
	for (let i = 0; i < 5; i++) {
		const start = messages.length;
		type(a, b, 1000);
		for (const message of messages.slice(start)) {
			away.receive(message);
		}

		const message = away.edit(new Edit([0, "", "c", away.value.length]));
		messages.push(message);
		a.receive(message);
		b.receive(message);
	}

	Assert.ok(a.log.packed.length > 0);
	Assert.ok(a.log.entries.length < 3000);

	// A copy which had it all in another order never had to reach back.
	const fresh = new Copy("d", base);
	for (const message of [...late, ...messages.slice(0, 5001), back, first]) {
		fresh.receive(message);
	}
	for (const message of messages.slice(5001)) {
		fresh.receive(message);
	}

	Assert.is(b.value, a.value);
	Assert.is(fresh.value, a.value);
	const joined = Copy.from("e", a.snapshot());
	Assert.is(joined.value, a.value);
	Assert.is(joined.snapshot().base, base);
	Assert.is(
		a.trim({b: b.version, c: a.version, d: a.version, e: a.version}) > 1000,
		true,
	);
	Assert.is(Copy.from("f", a.snapshot()).value, a.value);
});

test("an edit from before a packed block goes in place after a rebuild", () => {
	const a = new Copy("a", "0123456789");
	const b = new Copy("b", "0123456789");
	const c = new Copy("c", "0123456789");
	const d = new Copy("d", "0123456789");
	const messages: StateMessage[] = [];
	while (!a.log.packed.length) {
		messages.push(a.edit(new Edit([0, "", "x", a.value.length])));
	}

	// Two copies which had seen exactly what is packed make everything since
	// live, each other's edits included.
	const {count} = a.log.packed[0];
	const edges: StateMessage[] = [];
	for (const copy of [b, d]) {
		for (const message of messages.slice(0, count)) {
			copy.receive(message);
		}

		edges.push(copy.edit(new Edit([count + 5, "", "edge", copy.value.length])));
	}

	for (const edge of edges) {
		a.receive(edge);
	}

	Assert.is(a.log.packed.length, 1);
	Assert.ok(a.log.entries.every((entry) => entry.live));

	const late = c.edit(new Edit([5, "", "late", 10]));
	a.receive(late);
	const fresh = new Copy("e", "0123456789");
	for (const message of [late, ...edges, ...messages]) {
		fresh.receive(message);
	}

	Assert.is(a.value, fresh.value);
	Assert.ok(a.value.includes("late"));
});

test.run();
