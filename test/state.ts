import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {Edit} from "../src/edit.js";
import {
	EditableState,
	mapSelection,
	selectionRangeFromEdit,
} from "../src/state.js";
import type {
	SelectionRange,
	StateMessage,
	StatePresence,
} from "../src/state.js";

/****************************************/
/** * selectionRangeFromEdit tests     ***/
/****************************************/
const selTest = suite("selectionRangeFromEdit");

selTest("no-op edit returns undefined", () => {
	const edit = new Edit([5]);
	Assert.is(selectionRangeFromEdit(edit), undefined);
});

selTest("retain-only edit returns undefined", () => {
	const edit = Edit.diff("hello", "hello");
	Assert.is(selectionRangeFromEdit(edit), undefined);
});

selTest("insertion", () => {
	const edit = Edit.diff("hello", "hello world");
	const sel = selectionRangeFromEdit(edit);
	Assert.equal(sel, {start: 5, end: 11, direction: "none"});
});

selTest("deletion", () => {
	const edit = Edit.diff("hello world", "hello");
	const sel = selectionRangeFromEdit(edit);
	Assert.equal(sel, {start: 5, end: 5, direction: "none"});
});

selTest("replacement", () => {
	const edit = Edit.diff("hello", "hi");
	const sel = selectionRangeFromEdit(edit);
	// retain(0,1), delete(1,5,"ello"), insert(1,"i")
	Assert.equal(sel, {start: 1, end: 2, direction: "none"});
});

selTest("insertion at start", () => {
	const edit = Edit.diff("hello", "XXhello");
	const sel = selectionRangeFromEdit(edit);
	Assert.equal(sel, {start: 0, end: 2, direction: "none"});
});

selTest("deletion at start", () => {
	const edit = Edit.diff("hello", "llo");
	const sel = selectionRangeFromEdit(edit);
	Assert.equal(sel, {start: 0, end: 0, direction: "none"});
});

selTest("edge: empty string insertion", () => {
	const edit = Edit.diff("", "hello");
	const sel = selectionRangeFromEdit(edit);
	Assert.equal(sel, {start: 0, end: 5, direction: "none"});
});

selTest("multi-region: insertion then deletion", () => {
	// "hello world" -> "XXhello" (insert "XX" at start, delete " world" at end)
	const edit = new Edit([0, "", "XX", 5, " world", "", 11]);
	const sel = selectionRangeFromEdit(edit);
	// start stays at first change (0), end at last change (5 in new text)
	Assert.equal(sel, {start: 0, end: 7, direction: "none"});
});

selTest("edge: delete everything", () => {
	const edit = Edit.diff("hello", "");
	const sel = selectionRangeFromEdit(edit);
	Assert.equal(sel, {start: 0, end: 0, direction: "none"});
});

selTest.run();

/****************************************/
/** * EditableState tests              ***/
/****************************************/
const stateTest = suite("EditableState");

stateTest("constructor defaults", () => {
	const state = new EditableState();
	Assert.is(state.value, "");
	Assert.is(state.source, null);
	Assert.is(state.selection, undefined);
	Assert.ok(!state.canUndo());
	Assert.ok(!state.canRedo());
});

stateTest("constructor with initial value", () => {
	const state = new EditableState({value: "hello"});
	Assert.is(state.value, "hello");
});

stateTest("applyEdit updates value", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit);
	Assert.is(state.value, "hello world");
});

stateTest("applyEdit transforms keyer", () => {
	const state = new EditableState({value: "hello"});
	const key0 = state.keyer.keyAt(0);
	const key4 = state.keyer.keyAt(4);

	// Insert "XX" at position 2
	const edit = Edit.builder("hello").retain(2).insert("XX").retain(3).build();
	state.applyEdit(edit);

	Assert.is(state.keyer.keyAt(0), key0);
	Assert.is(state.keyer.keyAt(6), key4); // key4 shifted from 4 to 6
});

stateTest("applyEdit appends to history", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit);
	Assert.ok(state.canUndo());
});

stateTest("applyEdit skips history for source 'history'", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit, "history");
	Assert.ok(!state.canUndo());
});

stateTest("applyEdit skips history with history: false", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit, {history: false});
	Assert.is(state.value, "hello world");
	Assert.ok(!state.canUndo());
});

stateTest("applyEdit with options object passes source", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit, {source: "remote", history: false});
	Assert.is(state.source, "remote");
	Assert.ok(!state.canUndo());
});

stateTest("applyEdit computes selection", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit);
	Assert.equal(state.selection, {start: 5, end: 11, direction: "none"});
});

stateTest("applyEdit sets source", () => {
	const state = new EditableState({value: "hello"});
	const edit = Edit.diff("hello", "hello world");
	state.applyEdit(edit, "user");
	Assert.is(state.source, "user");
});

stateTest("applyEdit source defaults to null", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"), "user");
	Assert.is(state.source, "user");
	state.applyEdit(Edit.diff("hello world", "hello world!"));
	Assert.is(state.source, null);
});

stateTest("setValue diffs and applies", () => {
	const state = new EditableState({value: "hello"});
	state.setValue("hello world");
	Assert.is(state.value, "hello world");
	Assert.ok(state.canUndo());
});

stateTest("setValue passes source", () => {
	const state = new EditableState({value: "hello"});
	state.setValue("hello world", "programmatic");
	Assert.is(state.source, "programmatic");
});

stateTest("undo reverses edit", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	Assert.equal(state.undo()!.parts, [5, " world", "", 11]);
	Assert.is(state.value, "hello");
});

stateTest("undo returns null when nothing to undo", () => {
	const state = new EditableState({value: "hello"});
	Assert.is(state.undo(), null);
});

stateTest("undo sets source to 'history'", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.undo();
	Assert.is(state.source, "history");
});

stateTest("undo transforms keyer", () => {
	const state = new EditableState({value: "hello"});
	const key0 = state.keyer.keyAt(0);
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.undo();
	Assert.is(state.keyer.keyAt(0), key0);
});

stateTest("undo computes selection from inverted edit", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.undo();
	// Undo of insertion " world" is a deletion at position 5
	Assert.ok(state.selection != null);
	Assert.is(state.selection!.start, 5);
});

stateTest("redo re-applies edit", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.undo();
	Assert.equal(state.redo()!.parts, [5, "", " world", 5]);
	Assert.is(state.value, "hello world");
});

stateTest("redo returns null when nothing to redo", () => {
	const state = new EditableState({value: "hello"});
	Assert.is(state.redo(), null);
});

stateTest("redo sets source to 'history'", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.undo();
	state.redo();
	Assert.is(state.source, "history");
});

stateTest("new edit clears redo stack", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.undo();
	state.applyEdit(Edit.diff("hello", "hi"));
	Assert.is(state.canRedo(), false);
});

stateTest("multiple undo/redo with checkpoint", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.checkpoint();
	state.applyEdit(Edit.diff("hello world", "hello world!"));

	// Two separate undo units
	state.undo();
	Assert.is(state.value, "hello world");
	state.undo();
	Assert.is(state.value, "hello");

	state.redo();
	Assert.is(state.value, "hello world");
	state.redo();
	Assert.is(state.value, "hello world!");
});

stateTest("without checkpoint, simple edits compose", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.applyEdit(Edit.diff("hello world", "hello world!"));

	// Both edits composed into single undo unit
	state.undo();
	Assert.is(state.value, "hello");
});

stateTest("canUndo after apply", () => {
	const state = new EditableState({value: "hello"});
	Assert.is(state.canUndo(), false);
	state.applyEdit(Edit.diff("hello", "hello world"));
	Assert.is(state.canUndo(), true);
});

stateTest("canRedo after undo", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	Assert.is(state.canRedo(), false);
	state.undo();
	Assert.is(state.canRedo(), true);
});

stateTest("reset clears everything", () => {
	const state = new EditableState({value: "hello"});
	state.applyEdit(Edit.diff("hello", "hello world"));
	state.reset("new");
	Assert.is(state.value, "new");
	Assert.is(state.canUndo(), false);
	Assert.is(state.canRedo(), false);
	Assert.is(state.selection, undefined);
	Assert.is(state.source, "reset");
});

stateTest("reset reinitializes keyer", () => {
	const state = new EditableState({value: "hello"});
	state.keyer.keyAt(0);
	state.keyer.keyAt(1);
	Assert.is(state.keyer.keys.size, 2);
	state.reset("new");
	Assert.is(state.keyer.keys.size, 0);
});

stateTest("reset defaults to empty string", () => {
	const state = new EditableState({value: "hello"});
	state.reset();
	Assert.is(state.value, "");
});

stateTest.run();

/** * EditableState with collaboration ***/

const collabTest = suite("EditableState collaboration");

/** Copies of a document which deliver messages when told to. */
function network(
	value: string,
	sites: string[],
): {states: EditableState[]; sync(index?: number): void} {
	const queues = new Map<string, StateMessage[]>();
	const states = sites.map((site) => {
		queues.set(site, []);
		return new EditableState({
			value,
			id: site,
			send: (message) => {
				for (const other of sites) {
					if (other !== site) queues.get(other)!.push(message);
				}
			},
		});
	});
	return {
		states,

		/** Delivers everything queued for one site, or for all of them. */
		sync(index?: number) {
			for (let i = 0; i < states.length; i++) {
				if (index === undefined || index === i) {
					for (const message of queues.get(sites[i])!.splice(0)) {
						states[i].receive(message);
					}
				}
			}
		},
	};
}

collabTest("a state without an id generates one", () => {
	const a = new EditableState({value: "a"});
	const b = new EditableState({value: "a"});
	Assert.type(a.id, "string");
	Assert.ok(a.id.length > 0);
	Assert.is.not(a.id, b.id);
});

collabTest("trim keeps what undo and redo can take back", () => {
	const state = new EditableState({value: "ab"});
	state.applyEdit(new Edit([1, "", "X", 2]));
	state.checkpoint();
	state.applyEdit(new Edit([3, "", "Y", 3]));
	Assert.is(state.trim(), 0);
	Assert.ok(state.undo());
	Assert.ok(state.undo());
	Assert.is(state.value, "ab");
	Assert.ok(state.redo());
	Assert.is(state.value, "aXb");
	Assert.ok(state.redo());
	Assert.is(state.value, "aXbY");
});

collabTest("trim discards what undo can no longer reach", () => {
	const state = new EditableState({value: "ab"});
	state.applyEdit(new Edit([1, "", "X", 2]));
	state.reset(state.value);
	state.applyEdit(new Edit([3, "", "Y", 3]));
	state.history.undoStack.length = 0;
	state.history.current = undefined;
	Assert.is(state.size, 1);
	Assert.is(state.trim(), 1);
	Assert.is(state.size, 0);
	Assert.is(state.value, "aXbY");
	state.applyEdit(new Edit([0, "", "!", 4]));
	Assert.ok(state.undo());
	Assert.is(state.value, "aXbY");
});

collabTest("undo takes back its edits after edits outside the history", () => {
	const state = new EditableState({value: "abc"});
	state.applyEdit(new Edit([3, "", "!", 3]));
	state.applyEdit(new Edit([0, "a", "", 4]), {history: false});
	Assert.is(state.value, "bc!");
	Assert.ok(state.undo());
	Assert.is(state.value, "bc");
	Assert.ok(state.redo());
	Assert.is(state.value, "bc!");
});

collabTest("local edits are sent and remote edits are applied", () => {
	const {states, sync} = network("hello", ["a", "b"]);
	const [a, b] = states;
	a.applyEdit(new Edit([5, "", " world", 5]));
	b.applyEdit(new Edit([0, "h", "H", 5]));
	sync();
	Assert.is(a.value, "Hello world");
	Assert.is(b.value, "Hello world");
	Assert.is(b.source, "remote");
});

collabTest("a remote edit moves the selection instead of replacing it", () => {
	const {states, sync} = network("hello", ["a", "b"]);
	const [a, b] = states;
	a.applyEdit(new Edit([5, "", " world", 5]));
	sync();
	Assert.equal(a.selection, {start: 5, end: 11, direction: "none"});
	b.applyEdit(new Edit([0, "", ">> ", 11]));
	sync();
	Assert.is(a.value, ">> hello world");
	Assert.equal(a.selection, {start: 8, end: 14, direction: "none"});
});

collabTest("remote text typed at a caret goes after it", () => {
	const {states, sync} = network("ab", ["a", "b"]);
	const [a, b] = states;
	a.applyEdit(new Edit([1, "", "x", 2]));
	Assert.equal(a.selection, {start: 1, end: 2, direction: "none"});
	sync();
	// Collapse the caret after the "x", then b types right there.
	a.applyEdit(new Edit([2, "", "", 3]));
	b.applyEdit(new Edit([2, "", "y", 3]));
	sync();
	Assert.is(a.value, "axyb");
	Assert.equal(
		mapSelection({start: 2, end: 2, direction: "none"}, new Edit([
			2,
			"",
			"y",
			3,
		])),
		{start: 2, end: 2, direction: "none"},
	);
});

collabTest(
	"mapSelection keeps remote text at either end outside a range",
	() => {
		const range = {start: 1, end: 3, direction: "forward" as const};
		Assert.equal(mapSelection(range, new Edit([1, "", "X", 4])), {
			start: 2,
			end: 4,
			direction: "forward",
		});
		Assert.equal(mapSelection(range, new Edit([3, "", "X", 4])), {
			start: 1,
			end: 3,
			direction: "forward",
		});
		Assert.equal(mapSelection(range, new Edit([2, "", "X", 4])), {
			start: 1,
			end: 4,
			direction: "forward",
		});
		Assert.equal(mapSelection(range, new Edit([0, "abcd", "", 4])), {
			start: 0,
			end: 0,
			direction: "forward",
		});
		Assert.equal(mapSelection(range, new Edit([2, "cd", "", 4])), {
			start: 1,
			end: 2,
			direction: "forward",
		});
	},
);

collabTest("undo after a remote edit takes back only the local edit", () => {
	const {states, sync} = network("hello", ["a", "b"]);
	const [a, b] = states;
	a.applyEdit(new Edit([5, "", " world", 5]));
	sync();
	b.applyEdit(new Edit([0, "", ">> ", 11]));
	sync();
	Assert.ok(a.undo());
	Assert.is(a.value, ">> hello");
	Assert.equal(a.selection, {start: 8, end: 8, direction: "none"});
	sync();
	Assert.is(b.value, ">> hello");
	Assert.ok(a.redo());
	sync();
	Assert.is(a.value, ">> hello world");
	Assert.is(b.value, ">> hello world");
	Assert.ok(a.undo());
	sync();
	Assert.is(b.value, ">> hello");
});

collabTest("undo takes back a group of typing as one step", () => {
	const {states, sync} = network("", ["a", "b"]);
	const [a, b] = states;
	for (const c of "abc") {
		a.applyEdit(new Edit([a.value.length, "", c, a.value.length]));
	}
	sync();
	b.applyEdit(new Edit([3, "", "!", 3]));
	sync();
	Assert.is(a.value, "abc!");
	Assert.ok(a.undo());
	Assert.is(a.value, "!");
	Assert.not.ok(a.undo());
});

collabTest("a remote edit ends the current group of typing", () => {
	const {states, sync} = network("", ["a", "b"]);
	const [a, b] = states;
	a.applyEdit(new Edit([0, "", "a", 0]));
	b.applyEdit(new Edit([0, "", "B", 0]));
	sync();
	a.applyEdit(new Edit([a.value.indexOf("a") + 1, "", "b", 2]));
	Assert.is(a.value, "Bab");
	Assert.ok(a.undo());
	Assert.is(a.value, "Ba");
	Assert.ok(a.undo());
	Assert.is(a.value, "B");
});

collabTest(
	"undo skips an edit which someone else has already taken back",
	() => {
		const {states, sync} = network("abc", ["a", "b"]);
		const [a, b] = states;
		a.applyEdit(new Edit([0, "", "X", 3]));
		a.checkpoint();
		a.applyEdit(new Edit([4, "", "Y", 4]));
		sync();
		b.applyEdit(new Edit([4, "Y", "", 5]));
		sync();
		Assert.is(a.value, "Xabc");
		Assert.ok(a.undo());
		Assert.is(a.value, "abc");
	},
);

collabTest("copies which undo and redo at random converge", () => {
	let seed = 11;
	const rnd =
		() => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) /
		0x7fffffff;
	const ri = (n: number) => Math.floor(rnd() * n);
	for (let run = 0; run < 150; run++) {
		const {states, sync} = network("abc", ["a", "b", "c"]);
		for (let step = 0; step < 30; step++) {
			const state = states[ri(states.length)];
			const k = ri(6);
			if (k < 2) {
				const at = ri(state.value.length + 1);
				const builder = Edit.builder(state.value).retain(at);
				const edit = ri(2) && at < state.value.length
					? builder.delete(1).build()
					: builder.insert("xyz"[ri(3)]).build();
				state.applyEdit(edit);
				if (ri(3) === 0) state.checkpoint();
			} else if (k === 2) {
				state.undo();
			} else if (k === 3) {
				state.redo();
			} else {
				sync(ri(states.length));
			}
		}
		sync();
		const values = states.map((state) => state.value);
		Assert.ok(
			values.every((value) => value === values[0]),
			`run ${run}: ${JSON.stringify(values)}`,
		);
		for (const state of states) {
			Assert.is(
				new EditableState({snapshot: state.snapshot()}).value,
				state.value,
			);
		}
	}
});

collabTest("canUndo is false when others have taken back everything", () => {
	const {states, sync} = network("ab", ["a", "b"]);
	const [a, b] = states;
	a.applyEdit(new Edit([1, "", "XY", 2]));
	sync();
	Assert.ok(a.canUndo());
	b.applyEdit(new Edit([1, "XY", "", 4]));
	sync();
	Assert.is(a.value, "ab");
	Assert.not.ok(a.canUndo());
	Assert.not.ok(a.undo());
	Assert.not.ok(a.canRedo());
	a.applyEdit(new Edit([2, "", "!", 2]));
	Assert.ok(a.canUndo());
	Assert.ok(a.undo());
	Assert.is(a.value, "ab");
	Assert.ok(a.canRedo());
});

collabTest("a copy can join from another's snapshot", () => {
	const sent: StateMessage[] = [];
	const send = (message: StateMessage) => sent.push(message);
	const a = new EditableState({value: "hello", id: "a", send});
	a.applyEdit(new Edit([5, "", " world", 5]));
	const snapshot = JSON.parse(JSON.stringify(a.snapshot()));
	const c = new EditableState({id: "c", snapshot, send});
	Assert.is(c.value, "hello world");
	a.applyEdit(new Edit([11, "", "!", 11]));
	c.applyEdit(new Edit([0, "h", "H", 11]));
	for (const message of sent) {
		a.receive(message);
		c.receive(message);
	}
	Assert.is(a.value, "Hello world!");
	Assert.is(c.value, "Hello world!");
	Assert.is(new EditableState({snapshot}).value, "hello world");
});

collabTest("undo after a later group deleted some of its text", () => {
	const state = new EditableState({value: ""});
	state.applyEdit(new Edit([0, "", "ab", 0]));
	state.checkpoint();
	state.applyEdit(new Edit([1, "b", "", 2]));
	Assert.ok(state.undo());
	Assert.is(state.value, "ab");
	Assert.ok(state.undo());
	Assert.is(state.value, "");
	Assert.ok(state.redo());
	Assert.is(state.value, "ab");
	Assert.ok(state.redo());
	Assert.is(state.value, "a");
	Assert.ok(state.undo());
	Assert.ok(state.undo());
	Assert.is(state.value, "");
});

/** Two connected copies, delivering each message at once. */
function pair(value: string): [EditableState, EditableState] {
	const states: EditableState[] = [];
	for (const id of ["a", "b"]) {
		states.push(
			new EditableState({
				value,
				id,
				send: (message) => states[id === "a" ? 1 : 0].receive(message),
			}),
		);
	}

	return [states[0], states[1]];
}

function type(
	state: EditableState,
	at: number,
	del: number,
	ins: string,
): void {
	const value = state.value;
	state.checkpoint();
	state.applyEdit(
		Edit.builder(value)
			.retain(at)
			.delete(del)
			.insert(ins)
			.retain(value.length - at - del)
			.build(),
	);
}

collabTest("undo after a remote edit takes back restored text too", () => {
	const [a, b] = pair("Z");
	type(a, 0, 0, "ab");
	type(a, 1, 1, "");
	type(b, 2, 0, "!");
	Assert.ok(a.undo());
	Assert.is(a.value, "abZ!");
	Assert.ok(a.undo());
	Assert.is(a.value, "Z!");
	Assert.is(b.value, "Z!");
});

collabTest("undo after a remote edit restores text in its place", () => {
	const [a, b] = pair("abcdef");
	type(a, 4, 0, "xy");
	type(a, 6, 1, "x");
	type(a, 5, 3, "x");
	Assert.ok(a.undo());
	Assert.is(a.value, "abcdxyxf");
	type(b, 8, 0, ".");
	Assert.ok(a.undo());
	Assert.is(a.value, "abcdxyef.");
	Assert.is(b.value, "abcdxyef.");
});

collabTest("redo after a remote edit takes back restored text again", () => {
	const [a, b] = pair("Z");
	type(a, 0, 0, "ab");
	type(a, 1, 1, "");
	a.undo();
	a.undo();
	type(b, 1, 0, "!");
	Assert.ok(a.redo());
	Assert.is(a.value, "abZ!");
	Assert.ok(a.redo());
	Assert.is(a.value, "aZ!");
	Assert.is(b.value, "aZ!");
});

collabTest("redo leaves a group which undo passed over where it was", () => {
	const [a, b] = pair("");
	type(a, 0, 0, "x");
	type(a, 1, 0, "y");
	// Bob deletes Alice's "y", so her undo passes over it to her "x".
	type(b, 1, 1, "");
	Assert.ok(a.undo());
	Assert.is(a.value, "");
	// Bob takes his deletion back, so "y" is there again.
	Assert.ok(b.undo());
	Assert.is(a.value, "y");
	Assert.ok(a.canRedo());
	Assert.ok(a.redo());
	Assert.is(a.value, "xy");
	// Nothing is left to redo, and redo does not take "y" back.
	Assert.not.ok(a.canRedo());
	Assert.not.ok(a.redo());
	Assert.is(a.value, "xy");
	// The "y" group is back in its place, for undo to take back.
	Assert.ok(a.undo());
	Assert.is(a.value, "x");
	Assert.is(b.value, "x");
});

/** A small deterministic PRNG, so that failures can be replayed. */
function random(seed: number): () => number {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomEdit(value: string, next: () => number): Edit {
	const start = Math.floor(next() * (value.length + 1));
	const end = Math.min(
		value.length,
		start + (next() < 0.5 ? 0 : Math.floor(next() * 4)),
	);
	const inserted = next() < 0.3 && end > start
		? ""
		: "xyz".slice(0, 1 + Math.floor(next() * 3));
	return Edit.builder(value)
		.retain(start)
		.delete(end - start)
		.insert(inserted)
		.retain(value.length - end)
		.build();
}

collabTest("alone, undo and redo step through the values like a stack", () => {
	for (let run = 0; run < 300; run++) {
		const next = random(run + 1);
		const state = new EditableState({value: "abcdef"});
		const undos: string[] = [];
		const redos: string[] = [];
		for (let step = 0; step < 40; step++) {
			const roll = next();
			const where = `run ${run}, step ${step}`;
			if (roll < 0.55) {
				const edit = randomEdit(state.value, next);
				if (edit.normalize().operations().every((op) => op.type === "retain")) {
					continue;
				}

				undos.push(state.value);
				redos.length = 0;
				state.checkpoint();
				state.applyEdit(edit);
			} else if (roll < 0.8) {
				const value = state.value;
				Assert.is(state.canUndo(), undos.length > 0, where);
				Assert.is(state.undo() !== null, undos.length > 0, where);
				if (undos.length) {
					redos.push(value);
					Assert.is(state.value, undos.pop(), where);
				}
			} else {
				const value = state.value;
				Assert.is(state.canRedo(), redos.length > 0, where);
				Assert.is(state.redo() !== null, redos.length > 0, where);
				if (redos.length) {
					undos.push(value);
					Assert.is(state.value, redos.pop(), where);
				}
			}
		}
	}
});

collabTest("a saved copy resumes with its history", () => {
	for (let run = 0; run < 200; run++) {
		const next = random(run + 7);
		const original = new EditableState({value: "abcdef", id: "a"});
		const step = (state: EditableState, roll: number, edit: Edit | null) => {
			if (roll < 0.5 && edit) {
				if (roll < 0.25) state.checkpoint();
				state.applyEdit(edit);
			} else if (roll < 0.75) {
				state.undo();
			} else {
				state.redo();
			}
		};
		const plan: Array<[number, number, number]> = [];
		for (let i = 0; i < 60; i++) plan.push([next(), next(), next()]);
		const editFor = (state: EditableState, a: number, b: number) => {
			const edit = randomEdit(
				state.value,
				(() => {
					const values = [a, b, a * b, (a + b) / 2, 1 - a, 1 - b];
					let i = 0;
					return () => values[i++ % values.length];
				})(),
			);
			return edit.normalize().operations().every((op) => op.type === "retain")
				? null
				: edit;
		};
		for (let i = 0; i < 30; i++) {
			const [roll, a, b] = plan[i];
			step(original, roll, editFor(original, a, b));
		}
		const saved = JSON.parse(JSON.stringify(original.save()));
		const resumed = new EditableState({saved});
		Assert.is(resumed.id, "a");
		Assert.is(resumed.value, original.value);
		for (let i = 30; i < 60; i++) {
			const [roll, a, b] = plan[i];
			const where = `run ${run}, step ${i}`;
			Assert.is(resumed.canUndo(), original.canUndo(), where);
			Assert.is(resumed.canRedo(), original.canRedo(), where);
			const edit = editFor(original, a, b);
			step(original, roll, edit);
			step(resumed, roll, edit);
			Assert.is(resumed.value, original.value, where);
		}
	}
});

collabTest("a saved copy resumes among the others", () => {
	const toA: StateMessage[] = [];
	const toB: StateMessage[] = [];
	const a = new EditableState({
		value: "hello",
		id: "a",
		send: (m) => toB.push(m),
	});
	const b = new EditableState({
		value: "hello",
		id: "b",
		send: (m) => toA.push(m),
	});
	const deliver = (state: EditableState, queue: StateMessage[]) => {
		for (const message of queue.splice(0)) state.receive(message);
	};
	type(a, 5, 0, " world");
	type(a, 0, 1, "H");
	deliver(b, toB);
	type(b, 11, 0, "!");
	deliver(a, toA);
	// a reloads: it resumes from its save and goes on as before.
	const saved = JSON.parse(JSON.stringify(a.save()));
	const resumed = new EditableState({saved, send: (m) => toB.push(m)});
	Assert.is(resumed.value, "Hello world!");
	Assert.ok(resumed.undo());
	Assert.is(resumed.value, "hello world!");
	Assert.ok(resumed.undo());
	Assert.is(resumed.value, "hello!");
	deliver(b, toB);
	Assert.is(b.value, "hello!");
	type(b, 0, 0, ">");
	deliver(resumed, toA);
	Assert.ok(resumed.redo());
	Assert.is(resumed.value, ">hello world!");
	deliver(b, toB);
	Assert.is(b.value, ">hello world!");
});

collabTest(
	"a message whose clock does not follow its parents is refused",
	() => {
		const state = new EditableState({value: "", id: "a"});
		// A clock this high would leave every copy which took it no clocks to use.
		Assert.throws(() =>
			state.receive({
				id: [Number.MAX_SAFE_INTEGER - 1, "b"],
				parents: [],
				edit: [0, "", "x", 0],
			}));
		Assert.is(state.value, "");
		Assert.ok(
			state.receive({id: [1, "b"], parents: [], edit: [0, "", "x", 0]}),
		);
		Assert.is(state.value, "x");
	},
);

collabTest("messages carry their author, source and time when asked", () => {
	const sent: StateMessage[] = [];
	const state = new EditableState({
		id: "a",
		author: "ann",
		now: () => 1234.5,
		send: (message) => sent.push(message),
	});
	state.applyEdit(new Edit([0, "", "hi", 0]), "paste");
	state.applyEdit(new Edit([2, "", "!", 2]));
	state.undo();
	Assert.equal(sent.map(({author, source, time}) => ({author, source, time})), [
		{author: "ann", source: "paste", time: 1234},
		{author: "ann", source: undefined, time: 1234},
		{author: "ann", source: undefined, time: 1234},
	]);
	// Without the options, a message carries only the source it was given.
	const plain: StateMessage[] = [];
	new EditableState({send: (message) => plain.push(message)})
		.applyEdit(new Edit([0, "", "x", 0]), "type");
	Assert.equal(Object.keys(plain[0]).sort(), [
		"edit",
		"id",
		"parents",
		"source",
	]);
});

collabTest("undo, redo and receive return the change they made", () => {
	const sent: StateMessage[] = [];
	const send = (message: StateMessage) => sent.push(message);
	const a = new EditableState({value: "hello", id: "a", send});
	const b = new EditableState({value: "hello", id: "b"});
	a.applyEdit(new Edit([5, "", "!", 5]));
	Assert.equal(b.receive(sent[0])!.parts, [5, "", "!", 5]);
	// It had come already.
	Assert.is(b.receive(sent[0]), null);
	Assert.equal(a.undo()!.parts, [5, "!", "", 6]);
	Assert.is(a.undo(), null);
	Assert.equal(a.redo()!.parts, [5, "", "!", 5]);
	Assert.is(a.redo(), null);
});

collabTest("receive returns null when the change was already made", () => {
	const sent: StateMessage[] = [];
	const send = (message: StateMessage) => sent.push(message);
	const a = new EditableState({value: "ab", id: "a", send});
	const b = new EditableState({value: "ab", id: "b"});
	a.applyEdit(new Edit([0, "a", "", 2]));
	b.applyEdit(new Edit([0, "a", "", 2]));
	Assert.is(b.receive(sent[0]), null);
	Assert.is(b.value, "b");
});

collabTest("undoLimit drops the oldest steps, and lets trim go on", () => {
	const state = new EditableState({undoLimit: 2});
	for (const char of "abcde") {
		const {length} = state.value;
		state.applyEdit(new Edit([length, "", char, length]));
		state.checkpoint();
	}
	Assert.is(state.trim(), 3);
	Assert.ok(state.undo());
	Assert.ok(state.undo());
	Assert.not.ok(state.undo());
	Assert.is(state.value, "abc");
	Assert.ok(state.redo());
	Assert.is(state.value, "abcd");

	const none = new EditableState({undoLimit: 0});
	none.applyEdit(new Edit([0, "", "x", 0]));
	Assert.not.ok(none.canUndo());
	Assert.not.ok(none.undo());
	Assert.is(none.trim(), 1);
});

collabTest("a long run of undo between two busy copies stays fast", () => {
	// Each undo once rebuilt the document from the log: about 3 s for this.
	const {states, sync} = network("line\n".repeat(2000), ["a", "b"]);
	for (let i = 0; i < 400; i++) {
		for (const state of states) {
			const {length} = state.value;
			state.checkpoint();
			state.applyEdit(new Edit([(i * 97) % length, "", "abc", length]));
		}
		sync();
	}
	const [a, b] = states;
	const before = b.value;
	const start = performance.now();
	for (let i = 0; i < 400; i++) Assert.ok(a.undo());
	for (let i = 0; i < 400; i++) Assert.ok(a.redo());
	sync();
	Assert.ok(performance.now() - start < 1500);
	Assert.is(a.value, before);
	Assert.is(b.value, before);
});

// --- presence ---

type Sent = {message: StateMessage} | {presence: StatePresence};

/** Copies whose edits and presences wait in one queue, in the order sent. */
function company(
	value: string,
	ids: string[],
): {
	states: EditableState[];
	queues: Sent[][];
	deliver(i: number, count?: number): void;
	sync(): void;
	shared(): number;
} {
	const queues = ids.map((): Sent[] => []);
	let shared = 0;
	const states = ids.map((id, i) => {
		const post = (sent: Sent) => {
			for (let j = 0; j < ids.length; j++) {
				if (j !== i) queues[j].push(structuredClone(sent));
			}
		};
		return new EditableState({
			id,
			value,
			author: "user " + id,
			send: (message) => post({message}),
			share: (presence) => {
				shared++;
				post({presence});
			},
		});
	});
	const deliver = (i: number, count = Infinity) => {
		for (const sent of queues[i].splice(0, count)) {
			if ("message" in sent) states[i].receive(sent.message);
			else states[i].receivePresence(sent.presence);
		}
	};
	return {
		states,
		queues,
		deliver,
		sync: () => states.forEach((_, i) => deliver(i)),
		shared: () => shared,
	};
}

const at = (start: number, end = start): SelectionRange => ({
	start,
	end,
	direction: start === end ? "none" : "forward",
});

collabTest(
	"a selection shows in the other copies and moves with the text",
	() => {
		const {states: [a, b], sync} = company("hello world", ["a", "b"]);
		a.select(at(6, 11));
		sync();
		Assert.equal(b.peers, [{id: "a", author: "user a", selection: at(6, 11)}]);
		Assert.equal(a.peers, []);
		b.applyEdit(new Edit([0, "", ">> ", 11]));
		Assert.equal(b.peers[0].selection, at(9, 14));
		a.select(undefined);
		sync();
		Assert.equal(b.peers, []);
	},
);

collabTest("a selection is placed among edits its copy had not seen", () => {
	const {states: [a, b], sync} = company("hello world", ["a", "b"]);
	b.applyEdit(new Edit([0, "", ">> ", 11]));
	b.applyEdit(new Edit([3, "hello ", "", 14]));
	a.select(at(8));
	sync();
	Assert.is(b.value, ">> world");
	Assert.equal(b.peers[0].selection, at(5));
	Assert.equal(a.selection, at(5));
});

collabTest("typing moves the caret for everyone without a presence", () => {
	const {states: [a, b], sync, shared} = company("ab", ["a", "b"]);
	a.select(at(1));
	for (const [i, char] of ["x", "y", "z"].entries()) {
		a.applyEdit(new Edit([1 + i, "", char, 2 + i]));
		a.select(at(2 + i));
	}
	sync();
	Assert.is(shared(), 1);
	Assert.is(b.value, "axyzb");
	Assert.equal(b.peers[0].selection, at(4));
});

collabTest("a presence waits for the edits its copy had seen", () => {
	const {states: [a, b], queues, deliver} = company("", ["a", "b"]);
	a.select(at(0));
	a.applyEdit(new Edit([0, "", "abc", 0]));
	a.select(at(1));
	queues[1].reverse();
	deliver(1, 1);
	Assert.equal(b.peers, []);
	deliver(1);
	Assert.is(b.value, "abc");
	// The first presence comes last, and says nothing new.
	Assert.equal(b.peers[0].selection, at(1));
});

collabTest("a relay can say a copy left, and show it to those who join", () => {
	const {states: [a, server], sync} = company("abc", ["a", "server"]);
	a.select(at(2));
	sync();
	const presence = server.presence("a")!;
	const c = new EditableState({id: "c", snapshot: server.snapshot()});
	Assert.ok(c.receivePresence(presence));
	Assert.not.ok(c.receivePresence(presence));
	Assert.equal(c.peers[0].selection, at(2));
	Assert.ok(c.receivePresence({...presence, selection: null}));
	Assert.equal(c.peers, []);
	Assert.is(c.presence("a"), undefined);
	// It comes back, where it was or somewhere else.
	Assert.ok(c.receivePresence(presence));
	Assert.ok(c.receivePresence({...a.presence()!, selection: at(1)}));
	Assert.equal(c.peers[0].selection, at(1));
	Assert.throws(() =>
		c.receivePresence({...presence, selection: at(-1)}));
});

collabTest("everyone agrees where everyone is", () => {
	let seed = 7;
	const ri = (n: number) => {
		seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
		return Math.floor((seed / 0x7fffffff) * n);
	};
	for (let run = 0; run < 150; run++) {
		const {states, sync, deliver} = company("[]", ["a", "b", "c", "watcher"]);
		// Without deletions, a caret is always just behind some character, so
		// there is one right answer. With them, it only has to fit.
		const deletes = run % 2 === 1;
		for (let step = 0; step < 60; step++) {
			const i = ri(4);
			const state = states[i];
			const {length} = state.value;
			const kind = ri(4);
			if (kind === 0) {
				const start = ri(length + 1);
				state.select(at(start, start + ri(length - start + 1)));
			} else if (kind === 1 && i < 3) {
				const start = ri(length + 1);
				state.applyEdit(
					deletes && ri(2) && start < length
						? new Edit([start, state.value[start], "", length])
						: new Edit([start, "", "xyz"[i], length]),
				);
				if (deletes && ri(6) === 0) state.undo();
			} else {
				deliver(i, 1 + ri(6));
			}
			for (const {selection} of state.peers) {
				Assert.ok(selection.start >= 0 && selection.start <= selection.end);
				Assert.ok(selection.end <= state.value.length);
			}
		}
		sync();
		for (const state of states) {
			Assert.is(state.value, states[0].value);
			if (deletes) continue;
			for (const peer of state.peers) {
				const owner = states.find((other) => other.id === peer.id)!;
				Assert.equal(
					peer.selection,
					owner.presence()!.selection,
					`run ${run}: ${peer.id} in ${state.id}`,
				);
			}
		}
	}
});

collabTest("a paused copy holds what it receives until it resumes", () => {
	const {states: [a, b], sync} = network("ab", ["a", "b"]);
	a.pause();
	b.applyEdit(new Edit([0, "", ">> ", 2]));
	b.applyEdit(new Edit([5, "", "!", 5]));
	sync();
	Assert.is(a.value, "ab");
	a.applyEdit(new Edit([1, "", "x", 2]));
	a.select({start: 2, end: 2, direction: "none"});
	Assert.is(a.resume()!.apply("axb"), ">> axb!");
	Assert.is(a.value, ">> axb!");
	Assert.is(a.selection!.start, 5);
	Assert.is(a.resume(), null);
	sync();
	Assert.is(b.value, a.value);
});

collabTest("the state is up to date when it sends an edit", () => {
	const seen: Array<[value: string, undo: boolean, redo: boolean]> = [];
	const state: EditableState = new EditableState({
		send: () => seen.push([state.value, state.canUndo(), state.canRedo()]),
	});
	state.applyEdit(new Edit([0, "", "a", 0]));
	Assert.ok(state.canUndo());
	state.undo();
	Assert.ok(state.canRedo());
	state.redo();
	Assert.equal(seen, [
		["a", true, false],
		["", false, true],
		["a", true, false],
	]);
});

collabTest("a joined edit is undone with the last step, whatever it is", () => {
	const {states: [a, b], sync} = network("one two", ["a", "b"]);
	// Replaces a word, as typing over it does, while someone else types.
	a.applyEdit(new Edit([4, "two", "t", 7]));
	sync();
	b.setValue("> one t");
	sync();
	a.applyEdit(new Edit([7, "", "en", 7]), {join: true});
	sync();
	Assert.is(b.value, "> one ten");
	Assert.ok(a.undo());
	sync();
	Assert.is(a.value, "> one two");
	Assert.is(b.value, "> one two");
	Assert.not(a.canUndo());
	Assert.ok(a.redo());
	Assert.is(a.value, "> one ten");

	// Even once it has been undone and redone, and after a checkpoint.
	a.checkpoint();
	a.applyEdit(new Edit([0, ">", "#", 9]), {join: true});
	Assert.is(a.value, "# one ten");
	const saved =
		new EditableState({saved: JSON.parse(JSON.stringify(a.save()))});
	for (const state of [a, saved]) {
		Assert.ok(state.undo());
		Assert.is(state.value, "> one two");
		Assert.not(state.canUndo());
		Assert.ok(state.redo());
		Assert.is(state.value, "# one ten");
	}

	// Right after an undo, the last step is not what came before.
	a.setValue("# one ten!");
	a.setValue("# one ten!?", {join: true});
	a.undo();
	a.setValue("# one ten.", {join: true});
	a.undo();
	Assert.is(a.value, "# one ten");
	a.undo();
	Assert.is(a.value, "> one two");
});

collabTest("steps joined at random undo and redo whole", () => {
	let seed = 11;
	const random = (): number =>
		(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
	const pick = (n: number): number => Math.floor(random() * n);
	const change = (state: EditableState, join: boolean): void => {
		const {value} = state;
		const start = pick(value.length + 1);
		const end = Math.min(value.length, start + pick(3));
		const text = "xyz".slice(0, pick(4));
		state.applyEdit(
			new Edit([
				start,
				value.slice(start, end),
				text,
				value.length,
			]).normalize(),
			{join},
		);
	};

	for (let run = 0; run < 150; run++) {
		// Alone, each step is one place in a stack of values.
		const alone = new EditableState({value: "abcdef"});
		const values = [alone.value];
		for (let i = 0; i < 6; i++) {
			alone.checkpoint();
			alone.setValue(alone.value + i);
			for (let j = pick(4); j > 0; j--) {
				change(alone, true);
			}

			if (alone.value !== values[values.length - 1]) {
				values.push(alone.value);
			}
		}

		const seen = [alone.value];
		while (alone.undo()) {
			seen.push(alone.value);
		}

		Assert.equal(seen.reverse(), values, `run ${run}`);
		while (alone.redo());
		Assert.is(alone.value, values[values.length - 1]);

		// While others only add text, undoing it all leaves just theirs.
		const {states, sync} = network("abcdef", ["a", "b", "c"]);
		const [a, ...others] = states;
		for (let i = 0; i < 40; i++) {
			const action = random();
			if (action < 0.4) {
				const other = others[pick(2)];
				const {length} = other.value;
				other.applyEdit(
					new Edit([pick(length + 1), "", "BC"[pick(2)], length]),
				);
			} else if (action < 0.5) {
				a.undo();
			} else if (action < 0.6) {
				a.redo();
			} else {
				change(a, random() < 0.6);
			}

			if (random() < 0.4) {
				sync();
			}
		}

		sync();
		while (a.redo());
		const all = a.value;
		while (a.undo());
		sync();
		Assert.is(a.value.replace(/[BC]/g, ""), "abcdef", `run ${run}`);
		while (a.redo());
		sync();
		Assert.is(a.value, all, `run ${run}`);
		for (const other of others) {
			Assert.is(other.value, all, `run ${run}`);
		}
	}
});

collabTest(
	"a step keeps its name as it is joined, undone, redone, saved",
	() => {
		const state = new EditableState({id: "a", value: "one"});
		Assert.is(state.undoStep, undefined);
		state.setValue("one two");
		const first = state.undoStep;
		Assert.ok(first);
		state.checkpoint();
		state.setValue("one two three");
		const second = state.undoStep;
		Assert.is.not(second, first);
		state.setValue("1 two three", {join: true});
		Assert.is(state.undoStep, second);

		state.undo();
		Assert.is(state.redoStep, second);
		Assert.is(state.undoStep, first);
		state.redo();
		Assert.is(state.undoStep, second);
		Assert.is(state.redoStep, undefined);

		// Joining what was redone leaves the revert as the first of its edits.
		state.setValue("1 2 three", {join: true});
		Assert.is(state.undoStep, second);
		const saved = new EditableState({
			saved: JSON.parse(JSON.stringify(state.save())),
		});
		Assert.is(saved.undoStep, second);
		saved.undo();
		Assert.is(saved.value, "one two");
		Assert.is(saved.redoStep, second);
		Assert.is(saved.undoStep, first);
	},
);

collabTest("since() is what another copy lacks, however much is packed", () => {
	const options = {value: "base\n"};
	const a = new EditableState({...options, id: "a"});
	const b = new EditableState({...options, id: "b"});
	const catchUp = (to: EditableState, from: EditableState): number => {
		const messages = from.since(to.version);
		for (const message of JSON.parse(JSON.stringify(messages))) {
			to.receive(message);
		}

		return messages.length;
	};

	for (const count of [1, 5000, 3, 0, 2500]) {
		for (let i = 0; i < count; i++) {
			const {length} = a.value;
			a.applyEdit(new Edit([length, "", String(i % 10), length]));
		}

		Assert.is(catchUp(b, a), count);
		Assert.is(b.value, a.value);
		Assert.equal(b.version, a.version);
	}

	// Both ways, after both were changed, one of them by an undo.
	a.undo();
	b.setValue("b " + b.value);
	Assert.is(catchUp(b, a), 1);
	Assert.is(catchUp(a, b), 1);
	Assert.is(b.value, a.value);
	Assert.is(new EditableState({snapshot: a.snapshot()}).since({}).length, 7506);
});

collabTest("since() throws for a version which lacks trimmed edits", () => {
	const {states: [a, b], sync} = network("one", ["a", "b"]);
	a.applyEdit(new Edit([3, "", " two", 3]), {history: false});
	sync();
	b.applyEdit(new Edit([7, "", " three", 7]), {history: false});
	sync();
	Assert.ok(a.trim({b: b.version}) > 0);
	Assert.throws(() => a.since({}), (err: Error) => err.name === "TrimmedError");
	Assert.equal(a.since(b.version), []);
	a.setValue("zero one two three");
	Assert.is(a.since(b.version).length, 1);
});

collabTest(
	"a peer which leaves is gone, even if its caret was still waiting",
	() => {
		const messages: StateMessage[] = [];
		let shared: StatePresence;
		const b = new EditableState({
			id: "b",
			value: "hi",
			author: "Bea",
			send: (message) => messages.push(message),
			share: (presence) => (shared = presence),
		});
		const caret = (start: number): SelectionRange =>
			({start, end: start, direction: "none"});
		b.select(caret(1));
		const first = shared!;
		b.setValue("hi there");
		b.select(caret(3));
		const second = shared!;

		// The server and another client know the first, the second, or both.
		for (const known of [[first], [second], [first, second]]) {
			const server = new EditableState({id: "server", value: "hi"});
			const client = new EditableState({id: "client", value: "hi"});
			for (const presence of known) {
				server.receivePresence(presence);
				client.receivePresence(presence);
			}

			const left = server.removePeer("b")!;
			Assert.is(left.selection, null);
			Assert.is(left.author, "Bea");
			Assert.is(client.receivePresence(left), known[0] === first);
			Assert.is(client.receivePresence(left), false);
			Assert.is(server.removePeer("b"), undefined);
			for (const state of [server, client]) {
				Assert.equal(state.peers, []);
				state.receive(messages[0]);
				Assert.equal(state.peers, []);
			}

			// It comes back.
			b.select(caret(known.length + 4));
			Assert.ok(client.receivePresence(shared!));
			Assert.is(client.peers[0].selection.start, known.length + 4);
			b.select(caret(0));
		}
	},
);

collabTest("removing a peer leaves its edits expected", () => {
	const {states: [a, b, c], sync} = network("one", ["a", "b", "c"]);
	b.setValue("one b", {history: false});
	sync();
	const seen = b.version;
	b.select({start: 1, end: 1, direction: "none"});
	a.receivePresence(b.presence()!);
	Assert.is(a.removePeer("nobody"), undefined);
	Assert.is(a.removePeer("a"), undefined);
	Assert.ok(a.removePeer("b"));
	a.applyEdit(new Edit([5, "", " a", 5]), {history: false});
	b.setValue("b was away", {history: false});
	sync();
	Assert.is(a.value, b.value);
	Assert.is(a.value, c.value);
	Assert.is(a.trim({b: seen, c: c.version}) <= 1, true);
});

collabTest("a review says who typed what, and what changed", () => {
	const {states: [a, b], sync} = network("The cat sat.", ["a", "b"]);
	const start = a.version;
	a.setValue("The black cat sat.");
	sync();
	const middle = a.version;
	b.setValue("The black dog sat.");
	sync();
	const review = a.review();
	Assert.is(review.read(start), "The cat sat.");
	Assert.is(review.read(middle), "The black cat sat.");
	Assert.is(review.read(a.version), a.value);
	const [first, second] = review.messages.map((message) => message.id);
	Assert.equal(review.compare(middle), [
		{text: "The ", start: 0, change: null, id: null, by: []},
		{text: "black ", start: 4, change: null, id: first, by: []},
		{text: "cat", start: 10, change: "delete", id: null, by: [second]},
		{text: "dog", start: 13, change: "insert", id: second, by: [second]},
		{text: " sat.", start: 16, change: null, id: null, by: []},
	]);

	// Backward, the same change the other way.
	Assert.equal(
		review.compare(a.version, middle).filter((span) => span.change),
		[
			{text: "cat", start: 10, change: "insert", id: null, by: [second]},
			{text: "dog", start: 13, change: "delete", id: second, by: [second]},
		],
	);

	// Rejecting it is a step which can be undone, and everyone follows.
	const edit = a.revert([second]);
	Assert.ok(edit);
	sync();
	Assert.is(b.value, "The black cat sat.");
	Assert.is(a.revert([second]), null);
	Assert.ok(a.undo());
	sync();
	Assert.is(b.value, "The black dog sat.");
	Assert.ok(a.undo());
	Assert.is(a.value, "The dog sat.");
	Assert.not(a.canUndo());
});

collabTest(
	"a review agrees with the past, and its changes can be rejected",
	() => {
		let seed = 5;
		const random = (): number =>
			(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
		const pick = (n: number): number => Math.floor(random() * n);
		let rejected = 0;
		for (let run = 0; run < 200; run++) {
			// No character comes twice, so each can be told from the others.
			let next = 0x4e00;
			const {states, sync} = network("abcdef", ["a", "b", "c"]);
			const versions = [states[0].version];
			for (let i = 0; i < 30; i++) {
				const state = states[pick(3)];
				const action = random();
				if (action < 0.1) {
					state.undo();
				} else if (action < 0.15) {
					state.redo();
				} else if (action < 0.25) {
					const {messages} = state.review();
					if (messages.length) {
						state.revert([messages[pick(messages.length)].id]);
					}
				} else {
					const {value} = state;
					const at = pick(value.length + 1);
					const text = Array.from({length: pick(4)}, () =>
						String.fromCharCode(next++)).join("");
					state.applyEdit(
						new Edit([at, value.slice(at, at + pick(3)), text, value.length])
							.normalize(),
					);
				}

				versions.push(state.version);
				if (random() < 0.3) {
					sync();
				}
			}

			sync();
			const [state] = states;
			const review = state.review();
			const snapshot = state.snapshot();
			const from = versions[pick(versions.length)];
			const to = random() < 0.5
				? state.version
				: versions[pick(versions.length)];
			for (const version of [from, to]) {
				const past = new EditableState({
					snapshot: {
						...snapshot,
						messages: snapshot.messages.filter(({id: [clock, site]}) =>
							(version[site] ?? 0) >= clock),
					},
				});
				Assert.is(review.read(version), past.value, `run ${run}`);
			}

			const spans = review.compare(from, to);
			const textOf = (without: string): string =>
				spans.filter((span) => span.change !== without)
					.map((span) => span.text)
					.join("");
			Assert.is(textOf("insert"), review.read(from), `run ${run}`);
			Assert.is(textOf("delete"), review.read(to), `run ${run}`);

			for (const {text, change, by} of review.compare(from)) {
				Assert.is(by.length > 0, change !== null, `run ${run}`);
				if (change) {
					const copy = new EditableState({snapshot});
					Assert.ok(copy.revert(by), `run ${run}`);
					for (const char of text) {
						Assert.is(
							copy.value.includes(char),
							change === "delete",
							`run ${run}`,
						);
					}

					rejected++;
				}
			}
		}

		Assert.ok(rejected > 500);
	},
);

collabTest("a review can be kept up to date", () => {
	let seed = 9;
	const random = (n: number): number =>
		Math.floor(
			(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) /
				0x80000000 *
			n,
		);
	let late = 0;
	for (let run = 0; run < 150; run++) {
		const {states, sync} = network("abcdef", ["a", "b", "c"]);
		const act = (count: number): void => {
			for (let i = 0; i < count; i++) {
				const state = states[random(3)];
				const {value} = state;
				const at = random(value.length + 1);
				const action = random(10);
				if (action === 0) {
					state.undo();
				} else if (action === 1) {
					state.redo();
				} else {
					state.applyEdit(
						new Edit([
							at,
							value.slice(at, at + random(3)),
							"xyz".slice(random(4)),
							value.length,
						]).normalize(),
					);
				}

				if (!random(4)) {
					sync();
				}
			}
		};

		act(10);
		const review = states[0].review();
		act(20);
		sync();
		// Some again, and in any order, so that some wait and some come late.
		const {messages} = states[1].snapshot();
		for (const message of [...messages, ...messages.slice(5)]
			.map((message) => ({message, at: random(1000)}))
			.sort((a, b) => a.at - b.at)
			.map(({message}) => message)) {
			const before = review.messages.length;
			review.receive(message);
			late +=
				review.messages.length > before &&
			review.messages[review.messages.length - 1].id !== message.id
					? 1
					: 0;
		}

		const fresh = states[0].review();
		Assert.equal(review.version, states[0].version, `run ${run}`);
		Assert.equal(
			review.messages.map(({id}) => id),
			fresh.messages.map(({id}) => id),
		);
		const middle = Object.fromEntries(
			fresh.messages.slice(0, 12).map(({id: [clock, site]}) => [site, clock]),
		);
		for (const from of [undefined, middle]) {
			const spans = review.compare(from, undefined, {gone: true});
			Assert.equal(spans, fresh.compare(from, undefined, {gone: true}));
			const shown = spans.filter(({change}) => change !== "gone");
			const text = shown.map((span) => span.text).join("");
			for (const span of shown) {
				Assert.is(
					text.slice(span.start, span.start + span.text.length),
					span.text,
				);
			}
		}
	}

	Assert.ok(late > 100);
});

collabTest("a review can tell what came and went", () => {
	const state = new EditableState({id: "a", value: "The cat."});
	const start = state.version;
	state.setValue("The big cat.");
	const middle = state.version;
	state.applyEdit(new Edit([4, "big", "old", 12]));
	const [big, old] = state.review().messages.map((message) => message.id);
	const changes = (from?: Record<string, number>) =>
		state.review().compare(from, undefined, {gone: true})
			.filter((span) => span.change)
			.map(({text, change, id, by}) => ({text, change, id, by}));
	Assert.equal(changes(start).sort((a, b) => a.text < b.text ? -1 : 1), [
		{text: " ", change: "insert", id: big, by: [big]},
		{text: "big", change: "gone", id: big, by: [big, old]},
		{text: "old", change: "insert", id: old, by: [old]},
	]);
	Assert.not(state.review().compare(start).some((span) => span.text === "big"));
	Assert.not(changes(middle).some((span) => span.change === "gone"));

	// The last edit alone brings back what it replaced.
	state.revert([old]);
	Assert.is(state.value, "The big cat.");
	state.undo();
	state.revert([big, old]);
	Assert.is(state.value, "The cat.");
	const {id} = state.review().messages[state.review().messages.length - 1];
	const gone = changes(start).find((span) => span.text === "big")!;
	Assert.ok(gone.by.some((by) => by[0] === id[0]));
});

collabTest("a review of a long history, trimmed or packed", () => {
	const {states: [a, b], sync} = network("start", ["a", "b"]);
	for (let i = 0; i < 5000; i++) {
		const {length} = a.value;
		const at = i % 40 ? 1 + i % 40 : 0;
		a.applyEdit(new Edit([at, "", String(i % 10), length]), {history: false});
	}
	sync();
	b.setValue(b.value + " end", {history: false});
	sync();
	const review = a.review();
	Assert.is(review.read({}), "start");
	Assert.is(review.read(a.version), a.value);
	Assert.is(review.compare().map((span) => span.text).join(""), a.value);

	const trimmed = review.messages[0].id;
	Assert.ok(a.trim({b: b.version}) > 0);
	Assert.throws(() => a.revert([trimmed]), (err: Error) =>
		err.name === "TrimmedError");
	const rest = a.review();
	Assert.throws(() => rest.read({}), (err: Error) => err.name ===
		"TrimmedError");
	Assert.is(rest.read(a.version), a.value);
	Assert.is(rest.compare().map((span) => span.text).join(""), a.value);

	// It goes on from there, but cannot place an edit from before.
	b.applyEdit(new Edit([0, "", "more ", b.value.length]));
	const [message] = b.since(a.version);
	rest.receive(message);
	Assert.is(rest.read(b.version), b.value);
	Assert.throws(() =>
		rest.receive({id: [1, "c"], parents: [], edit: [0, "", "x", 5]}), (
		err: Error,
	) => err.name === "TrimmedError");
});

collabTest(
	"setValue leaves alone what someone types between its changes",
	() => {
		const value = "import a\n\nreturn 1;\n\nexport one;\n";
		const toBob: StateMessage[] = [];
		const toAda: StateMessage[] = [];
		const ada = new EditableState({
			value,
			id: "ada",
			send: (m) => toBob.push(m),
		});
		const bob = new EditableState({
			snapshot: ada.snapshot(),
			id: "bob",
			send: (m) => toAda.push(m),
		});
		const caret = value.indexOf(";");
		bob.applyEdit(Edit.builder(value).retain(caret).insert("23").build());
		bob.select({start: caret + 2, end: caret + 2, direction: "none"});
		ada.setValue("import b\n\nreturn 1;\n\nexport two;\n");
		toBob.forEach((message) => bob.receive(message));
		toAda.forEach((message) => ada.receive(message));

		Assert.is(bob.value, "import b\n\nreturn 123;\n\nexport two;\n");
		Assert.is(ada.value, bob.value);
		Assert.equal(bob.selection, {
			start: caret + 2,
			end: caret + 2,
			direction: "none",
		});
		const byAda = bob.review().compare()
			.filter((span) => span.change === "insert" && span.id![1] === "ada")
			.map((span) => span.text);
		Assert.equal(byAda, ["b", "two"]);
	},
);

/** A message which no copy could have made. */
const BAD: StateMessage = {id: [1, "z"], parents: [], edit: [99, "", "x", 99]};

collabTest(
	"what a message lets in counts even if some of it cannot go in",
	() => {
		const sent: StateMessage[] = [];
		const a = new EditableState({
			id: "a",
			value: "abc",
			send: (message) => sent.push(message),
		});
		const b = new EditableState({id: "b", value: "abc"});
		a.applyEdit(new Edit([0, "", "XX\n", 3]));
		b.select({start: 1, end: 1, direction: "none"});
		const [first] = sent;
		// These wait for it: one which cannot go in, between two which can.
		b.receive({id: [2, "y"], parents: [first.id], edit: [6, "", "!", 6]});
		b.receive({id: [2, "z"], parents: [first.id], edit: [9, "", "x", 9]});
		b.receive({id: [2, "a"], parents: [first.id], edit: [6, "", "?", 6]});
		Assert.throws(() => b.receive(first), /2@z does not fit/);
		Assert.is(b.value, "XX\nabc!?");
		Assert.is(b.source, "remote");
		Assert.is(b.selection!.start, 4);
		Assert.equal(b.version, {a: 2, y: 2});
		// The state still works, and takes the edits as had.
		Assert.is(b.receive(first), null);
		b.applyEdit(new Edit([8, "", ".", 8]));
		b.undo();
		Assert.is(b.value, "XX\nabc!?");
	},
);

collabTest("one bad message while paused loses none of the others", () => {
	const {states: [a, b]} = network("abc", ["a", "b"]);
	const sent: StateMessage[] = a.since({});
	Assert.equal(sent, []);
	a.applyEdit(new Edit([3, "", "d", 3]));
	a.applyEdit(new Edit([4, "", "e", 4]));
	const [first, second] = a.since({});
	b.pause();
	for (const message of [first, BAD, second]) {
		Assert.is(b.receive(message), null);
	}

	Assert.throws(() => b.resume(), /1@z does not fit/);
	Assert.is(b.value, "abcde");
	Assert.is(b.resume(), null);
	Assert.not.ok("z" in b.version);
});

collabTest("a TrimmedError is thrown before any other", () => {
	const a = new EditableState({id: "a", undoLimit: 0});
	a.setValue("abc");
	a.checkpoint();
	Assert.is(a.trim(), 1);
	const old: StateMessage = {id: [1, "y"], parents: [], edit: [0, "", "x", 0]};
	a.pause();
	a.receive({...BAD, id: [2, "z"], parents: [[1, "a"]]});
	a.receive(old);
	Assert.throws(() => a.resume(), (err: Error) => err.name === "TrimmedError");
	Assert.is(a.value, "abc");
});

collabTest("a review drops a message which no copy could have made", () => {
	const {states: [a]} = network("abc", ["a", "b"]);
	a.applyEdit(new Edit([0, "a", "A", 3]));
	const review = a.review();
	Assert.throws(() => review.receive(BAD), /does not fit/);
	Assert.equal(review.version, a.version);
	a.applyEdit(new Edit([3, "", "d", 3]));
	a.applyEdit(new Edit([1, "bc", "", 4]));
	for (const message of a.since(review.version)) {
		review.receive(message);
	}

	Assert.equal(review.compare(), a.review().compare());
	Assert.is(review.read(a.version), "Ad");
});

collabTest.run();
