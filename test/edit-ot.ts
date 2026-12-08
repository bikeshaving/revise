/**
 * Tests for Edit.transform as the base for a two-party protocol: clients
 * around a server which puts every edit in one order.
 *
 * Properties which hold are asserted with fast-check. Behavior which is known
 * to be wrong or surprising is pinned in tests named "KNOWN GAP: ...", which
 * assert the current behavior so that a change to it gets noticed.
 *
 * Three or more peers which exchange edits directly need more than transform
 * can give. See Replica, and test/replica.ts.
 *
 * Generators use tiny alphabets and short strings so that same-index
 * collisions, overlapping deletes and coincidental prefix/suffix matches
 * (which normalize() reacts to) are frequent.
 */
import fc from "fast-check";
import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {Edit} from "../src/edit.js";
import {EditableState} from "../src/state.js";

const test = suite("Edit transform protocol");

const RUNS = 2000;

type Op = {t: "r" | "d"; n: number} | {t: "i"; s: string};

function arbitraryOps(units: string[]): fc.Arbitrary<Op[]> {
	const text = fc
		.array(fc.constantFrom(...units), {minLength: 1, maxLength: 3})
		.map((a) => a.join(""));
	return fc.array(
		fc.oneof(
			fc.record({
				t: fc.constant("r" as const),
				n: fc.integer({min: 1, max: 3}),
			}),
			fc.record({
				t: fc.constant("d" as const),
				n: fc.integer({min: 1, max: 3}),
			}),
			fc.record({t: fc.constant("i" as const), s: text}),
		),
		{maxLength: 6},
	);
}

/**
 * Builds an edit from ops, counting retain/delete lengths in code points so
 * that the input edit never splits a surrogate pair.
 */
function buildEdit(base: string, ops: Op[]): Edit {
	const cps = Array.from(base);
	let i = 0;
	const builder = Edit.builder(base);
	for (const o of ops) {
		if (o.t === "i") {
			builder.insert(o.s);
		} else {
			const n = Math.min(o.n, cps.length - i);
			if (n <= 0) continue;
			const len = cps.slice(i, i + n).join("").length;
			i += n;
			if (o.t === "r") builder.retain(len);
			else builder.delete(len);
		}
	}
	return builder.build();
}

type Mode = "raw" | "normalized" | "diff";

function arbitraryEdit(
	base: string,
	units: string[],
	mode: Mode,
): fc.Arbitrary<Edit> {
	if (mode === "diff") {
		return fc
			.array(fc.constantFrom(...units), {maxLength: 6})
			.map((a) => Edit.diff(base, a.join("")));
	}
	return arbitraryOps(units).map((ops) => {
		const edit = buildEdit(base, ops);
		return mode === "normalized" ? edit.normalize() : edit;
	});
}

function arbitraryBase(units: string[]): fc.Arbitrary<string> {
	return fc
		.array(fc.constantFrom(...units), {maxLength: 6})
		.map((a) => a.join(""));
}

function arbitraryPair(
	units: string[],
	mode: Mode,
): fc.Arbitrary<[string, Edit, Edit]> {
	return arbitraryBase(units).chain((base) =>
		fc.tuple(
			fc.constant(base),
			arbitraryEdit(base, units, mode),
			arbitraryEdit(base, units, mode),
		),
	);
}

/** Asserts that `edit` is a valid edit of `text`: lengths and deleted strings match. */
function assertValidOn(edit: Edit, text: string, label: string): void {
	Assert.is(
		edit.parts[edit.parts.length - 1],
		text.length,
		`${label}: edit length ${JSON.stringify(edit.parts)} vs text ${JSON.stringify(text)}`,
	);
	for (const op of edit.operations()) {
		if (op.type === "delete") {
			Assert.is(
				text.slice(op.start, op.end),
				op.value,
				`${label}: deleted text mismatch`,
			);
		}
	}
}

const ALPHABETS: Array<[string, string[]]> = [
	["{a}", ["a"]],
	["{a,b}", ["a", "b"]],
	["{a,😀,😁} (non-BMP)", ["a", "😀", "😁"]],
];
const MODES: Mode[] = ["raw", "normalized", "diff"];

// --- TP1, validity, invertibility, role swap ---

for (const [name, units] of ALPHABETS) {
	for (const mode of MODES) {
		test(`TP1 + validity + invertibility, alphabet ${name}, ${mode} edits`, () => {
			fc.assert(fc.property(arbitraryPair(units, mode), ([base, a, b]) => {
				const afterA = a.apply(base);
				const afterB = b.apply(base);

				const [a1, b1] = a.transform(b);
				// TP1
				Assert.is(b1.apply(afterA), a1.apply(afterB));
				// Transformed edits are valid on the text they apply to.
				assertValidOn(b1, afterA, "B'");
				assertValidOn(a1, afterB, "A'");
				// ...and therefore invertible.
				Assert.is(b1.invert().apply(b1.apply(afterA)), afterA);
				Assert.is(a1.invert().apply(a1.apply(afterB)), afterB);

				// Swapping roles also converges (to a possibly different doc).
				const [b2, a2] = b.transform(a);
				Assert.is(a2.apply(afterB), b2.apply(afterA));
				assertValidOn(a2, afterB, "A' (swapped)");
				assertValidOn(b2, afterA, "B' (swapped)");

				// Deterministic.
				const [a3, b3] = a.transform(b);
				Assert.equal(a3.parts, a1.parts);
				Assert.equal(b3.parts, b1.parts);
			}), {numRuns: RUNS});
		});
	}
}

// --- tie-breaking ---

test("tie-break: pure inserts at the same index, `this` goes first", () => {
	fc.assert(fc.property(
		arbitraryBase(["a", "b"]).chain((base) =>
			fc.tuple(
				fc.constant(base),
				fc.integer({min: 0, max: base.length}),
				fc.string({
					minLength: 1,
					maxLength: 3,
					unit: fc.constantFrom("x", "y", "a"),
				}),
				fc.string({
					minLength: 1,
					maxLength: 3,
					unit: fc.constantFrom("x", "y", "a"),
				}),
			),
		),
		([base, p, x, y]) => {
			const a = Edit.builder(base).retain(p).insert(x).build();
			const b = Edit.builder(base).retain(p).insert(y).build();
			const expectedAB = base.slice(0, p) + x + y + base.slice(p);
			const [a1, b1] = a.transform(b);
			Assert.is(b1.apply(a.apply(base)), expectedAB);
			Assert.is(a1.apply(b.apply(base)), expectedAB);
			const expectedBA = base.slice(0, p) + y + x + base.slice(p);
			const [b2, a2] = b.transform(a);
			Assert.is(a2.apply(b.apply(base)), expectedBA);
			Assert.is(b2.apply(a.apply(base)), expectedBA);
		},
	), {numRuns: RUNS});
});

test("tie-break: a replacement's insert is anchored at the END of its own deletion", () => {
	const base = "abcd";
	const a = new Edit([1, "bc", "X", 4]); // replace "bc" with "X"
	// B inserts at 3 (end of A's deletion): same anchor, `this` wins.
	{
		const b = new Edit([3, "", "Y", 4]);
		const [, b1] = a.transform(b);
		Assert.is(b1.apply(a.apply(base)), "aXYd");
		const [, a2] = b.transform(a);
		Assert.is(a2.apply(b.apply(base)), "aYXd");
	}
	// B inserts at 1 (start of A's deletion): Y anchors at 1 < 3, so Y is
	// first regardless of which side is `this`.
	{
		const b = new Edit([1, "", "Y", 4]);
		const [, b1] = a.transform(b);
		Assert.is(b1.apply(a.apply(base)), "aYXd");
		const [, a2] = b.transform(a);
		Assert.is(a2.apply(b.apply(base)), "aYXd");
	}
});

// --- inserts inside a concurrent deletion ---

test("kept: an insert strictly inside a concurrent deletion survives", () => {
	const base = "abcd";
	const typed = new Edit([2, "", "X", 4]);
	const deleted = new Edit([1, "bc", "", 4]);
	const [t1, d1] = typed.transform(deleted);
	Assert.is(d1.apply(typed.apply(base)), "aXd");
	Assert.is(t1.apply(deleted.apply(base)), "aXd");
	// The deletion is split around the insert.
	Assert.equal(d1.parts, [1, "b", "", 3, "c", "", 5]);
});

test("kept: a replacement's insert survives a concurrent delete which overlaps either end", () => {
	const base = "abcd";
	const replace = new Edit([1, "bc", "X", 4]); // X anchored at 3
	{
		const del = new Edit([2, "cd", "", 4]); // 3 is strictly inside [2,4)
		const [, d1] = replace.transform(del);
		Assert.is(d1.apply(replace.apply(base)), "aX");
	}
	{
		const del = new Edit([0, "ab", "", 4]); // 3 is outside [0,2)
		const [, d1] = replace.transform(del);
		Assert.is(d1.apply(replace.apply(base)), "Xd");
	}
});

test("kept: no insert is ever dropped by transform", () => {
	// Insertions use letters the base never contains, so that normalize()
	// has nothing in common to trim from them.
	const pair = arbitraryBase(["a", "b"]).chain((base) =>
		fc.tuple(
			arbitraryEdit(base, ["x", "y"], "raw"),
			arbitraryEdit(base, ["x", "y"], "raw"),
		),
	);
	fc.assert(fc.property(pair, ([a, b]) => {
		const insertedText = (edit: Edit) =>
			edit
				.operations()
				.map((op) => (op.type === "insert" ? op.value : ""))
				.join("");
		const [a1, b1] = a.transform(b);
		Assert.is(insertedText(a1), insertedText(a));
		Assert.is(insertedText(b1), insertedText(b));
	}), {numRuns: RUNS});
});

// --- transform vs compose ---

test("KNOWN GAP: transforming against a composed edit differs from transforming against its parts", () => {
	// B1 deletes "b" and B2 types "ba". compose() normalizes the pair to
	// "keep b, insert a", so the composed edit no longer deletes the "b"
	// which A also deletes. A protocol must not compose edits which another
	// party transforms against one at a time.
	const a = new Edit([0, "b", "", 1]);
	const b1 = new Edit([0, "b", "", 1]);
	const b2 = new Edit([0, "", "ba", 0]);
	const b = b1.compose(b2);
	Assert.equal(b.parts, [1, "", "a", 1]);
	const [aOverComposed] = a.transform(b);
	const [a1] = a.transform(b1);
	const [a12] = a1.transform(b2);
	Assert.is(aOverComposed.apply("ba"), "a");
	Assert.is(a12.apply("ba"), "ba");
});

// --- Protocol simulation: central server, one in-flight + one buffer per client ---

interface Client {
	doc: string;
	revision: number;
	inflight: Edit | null;
	buffer: Edit | null;
	inbox: Array<{edit: Edit; ack: boolean}>;
}

/**
 * Simulates the ot.js-style protocol the plan describes. Convention: the
 * client's own edit is always `this` in transform (server and client agree).
 * The server transforms an incoming edit over each history entry one at a
 * time; it never composes history.
 */
function simulate(
	base: string,
	steps: Array<{
		kind: "local" | "send" | "server" | "deliver";
		client: number;
		ops: Op[];
	}>,
	nClients: number,
): {server: string; clients: string[]} {
	const server = {
		doc: base,
		history: [] as Edit[],
		queue: [] as Array<{client: number; revision: number; edit: Edit}>,
	};
	const clients: Client[] = [];
	for (let i = 0; i < nClients; i++) {
		clients.push({
			doc: base,
			revision: 0,
			inflight: null,
			buffer: null,
			inbox: [],
		});
	}

	const send = (i: number) => {
		const c = clients[i];
		if (!c.inflight && c.buffer) {
			c.inflight = c.buffer;
			c.buffer = null;
			server.queue.push({client: i, revision: c.revision, edit: c.inflight});
		}
	};

	const serverStep = () => {
		const msg = server.queue.shift();
		if (!msg) return;
		let edit = msg.edit;
		for (const h of server.history.slice(msg.revision)) {
			[edit] = edit.transform(h);
		}
		// Server-side validity check before applying.
		assertValidOn(edit, server.doc, "server");
		server.doc = edit.apply(server.doc);
		server.history.push(edit);
		clients.forEach((c, i) => c.inbox.push({edit, ack: i === msg.client}));
	};

	const deliver = (i: number) => {
		const c = clients[i];
		const msg = c.inbox.shift();
		if (!msg) return;
		c.revision++;
		if (msg.ack) {
			c.inflight = null;
			send(i);
			return;
		}
		let remote = msg.edit;
		if (c.inflight) [c.inflight, remote] = c.inflight.transform(remote);
		if (c.buffer) [c.buffer, remote] = c.buffer.transform(remote);
		assertValidOn(remote, c.doc, "client");
		c.doc = remote.apply(c.doc);
	};

	for (const step of steps) {
		const i = step.client % nClients;
		switch (step.kind) {
			case "local": {
				const c = clients[i];
				const edit = buildEdit(c.doc, step.ops).normalize();
				c.doc = edit.apply(c.doc);
				c.buffer = c.buffer ? c.buffer.compose(edit) : edit;
				break;
			}
			case "send":
				send(i);
				break;
			case "server":
				serverStep();
				break;
			case "deliver":
				deliver(i);
				break;
		}
	}
	// Drain everything.
	for (let guard = 0; guard < 1000; guard++) {
		clients.forEach((_, i) => send(i));
		if (
			!server.queue.length &&
			clients.every((c) => !c.inbox.length && !c.inflight && !c.buffer)
		) break;
		serverStep();
		clients.forEach((_, i) => {
			while (clients[i].inbox.length) deliver(i);
		});
	}
	return {server: server.doc, clients: clients.map((c) => c.doc)};
}

test("protocol simulation: 3 clients + central server converge", () => {
	const units = ["a", "b"];
	fc.assert(fc.property(
		arbitraryBase(units),
		fc.array(
			fc.record({
				kind: fc.constantFrom(
					"local" as const,
					"send" as const,
					"server" as const,
					"deliver" as const,
				),
				client: fc.integer({min: 0, max: 2}),
				ops: arbitraryOps(units),
			}),
			{maxLength: 30},
		),
		(base, steps) => {
			const {server, clients} = simulate(base, steps, 3);
			for (const doc of clients) Assert.is(doc, server);
		},
	), {numRuns: 3000});
});

// --- what EditableState / EditHistory do with remote edits ---

test("KNOWN GAP: state: remote edit with history:false still moves the local selection to the remote edit", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(new Edit([
		0,
		"",
		"X",
		5,
	]), {source: "remote", history: false});
	Assert.equal(state.selection, {start: 0, end: 1, direction: "none"});
});

test("KNOWN GAP: state: undo after a remote edit applies a stale inverse and silently corrupts", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(new Edit([5, "", " world", 5]));
	state.checkpoint();
	state.applyEdit(new Edit([0, "", "X", 11]), {
		source: "remote",
		history: false,
	});
	Assert.is(state.value, "Xhello world");
	state.undo();
	// Correct would be "Xhello". The stale inverse deletes the wrong range
	// and Edit.apply truncates because it never checks the text length.
	Assert.is(state.value, "Xhell");
});

test("KNOWN GAP: state: local edit after a remote edit throws when history merges into `current`", () => {
	const state = new EditableState({value: ""});
	state.applyEdit(new Edit([0, "", "a", 0]));
	state.applyEdit(new Edit([
		1,
		"",
		"Z",
		1,
	]), {source: "remote", history: false});
	Assert.throws(() =>
		state.applyEdit(new Edit([2, "", "b", 2])), /Length mismatch/);
	// The value was already updated before history.append threw.
	Assert.is(state.value, "aZb");
});

test("KNOWN GAP: Edit.apply does not validate the text it is applied to", () => {
	Assert.is(new Edit([1, "xyz", "", 4]).apply("abcdefg"), "a");
});

test.run();
