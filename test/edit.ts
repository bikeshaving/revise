import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {Edit} from "../src/edit";

const test = suite("Edit");
test("empty operations", () => {
	Assert.equal(new Edit([0]).operations(), []);
});

test("edit 1", () => {
	const edit = new Edit([5, "", "oo", 11]);
	Assert.is(edit.apply("hello world"), "hellooo world");
	Assert.equal(edit.operations(), [
		{type: "retain", start: 0, end: 5},
		{type: "insert", start: 5, value: "oo"},
		{type: "retain", start: 5, end: 11},
	]);
});

test("edit 2", () => {
	const edit = new Edit([1, "ello wor", "era", 11]);
	Assert.is(edit.apply("hello world"), "herald");
	Assert.equal(edit.operations(), [
		{type: "retain", start: 0, end: 1},
		{type: "delete", start: 1, end: 9, value: "ello wor"},
		{type: "insert", start: 1, value: "era"},
		{type: "retain", start: 9, end: 11},
	]);
});

test("edit 3", () => {
	const edit = new Edit([0, "he", "je", 5, " world", "", 11]);
	Assert.is(edit.apply("hello world"), "jello");
	Assert.equal(edit.operations(), [
		{type: "delete", start: 0, end: 2, value: "he"},
		{type: "insert", start: 0, value: "je"},
		{type: "retain", start: 2, end: 5},
		{type: "delete", start: 5, end: 11, value: " world"},
	]);
});

test("edit 4", () => {
	const edit = new Edit([4, "", " ", 5, " world", "n Earth", 11]);
	Assert.is(edit.apply("hello world"), "hell on Earth");
	Assert.equal(edit.operations(), [
		{type: "retain", start: 0, end: 4},
		{type: "insert", start: 4, value: " "},
		{type: "retain", start: 4, end: 5},
		{type: "delete", start: 5, end: 11, value: " world"},
		{type: "insert", start: 5, value: "n Earth"},
	]);
});

test("edit 5", () => {
	const edit = new Edit([6, "world", "buddy", 11]);
	Assert.is(edit.apply("hello world"), "hello buddy");
	Assert.equal(edit.operations(), [
		{type: "retain", start: 0, end: 6},
		{type: "delete", start: 6, end: 11, value: "world"},
		{type: "insert", start: 6, value: "buddy"},
	]);
});

test("edit 6", () => {
	const edit = new Edit([10, "d", "", 11]);
	Assert.is(edit.apply("hello world"), "hello worl");
	Assert.equal(edit.operations(), [
		{type: "retain", start: 0, end: 10},
		{type: "delete", start: 10, end: 11, value: "d"},
	]);
});

test("edit 7", () => {
	const edit = new Edit([11, "", "s", 11]);
	Assert.is(edit.apply("hello world"), "hello worlds");
	Assert.equal(edit.operations(), [
		{type: "retain", start: 0, end: 11},
		{type: "insert", start: 11, value: "s"},
	]);
});

test("compose 1", () => {
	// s0: "hello world"
	// dA:  =--------==
	//              "era"
	// iA: "=========+++=="
	// sA: "herald"
	// dB:  ======
	// iB:  ======+
	// sB: "heralds"
	const editA = new Edit([1, "ello wor", "era", 11]);
	const editB = new Edit([6, "", "s", 6]);
	const result = new Edit([2, "llo wor", "ra", 11, "", "s", 11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 2", () => {
	// s0: "hello world"
	// dA:  ===========
	//          "oo"
	// iA: "=====++======"
	// sA: "hellooo world"
	// dB:  =====--======
	// iB:  =============
	// sB: "hello world"
	const editA = new Edit([5, "", "oo", 11]);
	const editB = new Edit([5, "oo", "", 13]);
	const result = new Edit([11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 3", () => {
	// s0: "hello world"
	// dA:  =====-=====
	// iA:  ===========
	// sA: "helloworld"
	// dB:  ==========
	//          "_"
	// iB:  =====+=====
	// sB: "hello_world"
	const editA = new Edit([5, " ", "", 11]);
	const editB = new Edit([5, "", "_", 10]);
	const result = new Edit([5, " ", "_", 11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 4", () => {
	// s0: "hello world"
	// dA:  ==-------==
	// iA:  ===========
	// sA: "held"
	// dB:  ===-
	//         "lo"
	// iB:  ====++
	// sB: "hello"
	const editA = new Edit([2, "llo wor", "", 11]);
	const editB = new Edit([3, "d", "lo", 4]);
	const result = new Edit([2, "llo wor", "", 10, "d", "lo", 11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 5", () => {
	// s0: "hello world"
	// dA:  =====------
	// iA:  ===========
	// sA: "hello"
	// dB:  =====
	//          " world"
	// iB:  =====++++++
	// sB: "hello world"
	const editA = new Edit([5, " world", "", 11]);
	const editB = new Edit([5, "", " world", 5]);
	const result = new Edit([11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 6", () => {
	// s0: "hello world"
	// dA:  =====------
	// iA:  ===========
	// sA: "hello"
	// dB:  =====
	//          " word"
	// iB:  =====+++++
	// sB: "hello word"
	// dA:  =====------
	// dB:  ===========
	// dA:  =====------=====
	// iB:  ===========+++++
	// dB:  ================
	//     "hello world word"
	// do:  =====++++=======
	// io:  ===========++++=
	//     "hello worldd"
	// dA:  =========--=
	// iB:  ===========+
	// dB:  ============
	//                "d"
	// ic:  ===========+
	// dc:  =========--=
	const editA = new Edit([5, " world", "", 11]);
	const editB = new Edit([5, "", " word", 5]);
	const result = new Edit([9, "l", "", 11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 7", () => {
	// s0: "hello world"
	// dA:  =====-=====
	// iA:  ===========
	// sA: "helloworld"
	// dB:  ==========
	//          " "
	// iB:  =====+=====
	// sB: "hello world"
	const editA = new Edit([5, " ", "", 11]);
	const editB = new Edit([5, "", " ", 10]);
	const result = new Edit([11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 8", () => {
	// s0: "hello world"
	// dA:  =====-=====
	// iA:  =====++======
	// sA: "hello__world"
	// dB:  =====--=====
	//          "    "
	// iB:  =====++++=====
	// sB: "hello     world"
	//
	//      hello " "
	// iB:  =====++++=====
	//          "__"
	// dB:  =====--======
	const editA = new Edit([5, " ", "__", 11]);
	const editB = new Edit([5, "__", "    ", 12]);
	const result = new Edit([6, "", "   ", 11]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 9", () => {
	// s0: "x"
	// dA:  -
	//      "ab"
	// iA:  =++
	// sA: "ab"
	// dB:  ==
	// iB:  =+=
	// sB: "aab"
	const editA = new Edit([0, "x", "ab", 1]);
	const editB = new Edit([1, "", "a", 2]);
	const result = new Edit([0, "x", "aab", 1]);
	Assert.equal(editA.compose(editB), result);
});

test("compose 10: insert-then-delete cancellation", () => {
	// s0: "abcdef"
	// dA:  ===---
	//     "xyz"
	// iA:  +++======
	// sA: "xyzabc"
	// dB:  ----==
	//         "hi"
	// iB:  ====++==
	// sB: "hibc"
	const editA = new Edit([0, "", "xyz", 3, "def", "", 6]);
	const editB = new Edit([0, "xyza", "hi", 6]);
	const composed = editA.compose(editB);
	Assert.is(composed.apply("abcdef"), "hibc");
	Assert.is(composed.apply("abcdef"), editB.apply(editA.apply("abcdef")));
});

test("compose 11: associativity with cancellation", () => {
	// s0: "abcdefg"
	// dA:  =======
	//     "xyz"
	// iA:  +++=======
	// sA: "xyzabcdefg"
	// dB:  =======---
	//               "hijk"
	// iB:  ==========++++
	// sB: "xyzabcdhijk"
	// dC:  ----=======
	//         "mn"
	// iC:  ====++=======
	// sC: "mnbcdhijk"
	const eA = new Edit([0, "", "xyz", 7]);
	const eB = new Edit([7, "efg", "hijk", 10]);
	const eC = new Edit([0, "xyza", "mn", 11]);
	const expected = eC.apply(eB.apply(eA.apply("abcdefg")));
	Assert.is(expected, "mnbcdhijk");
	Assert.is(eA.compose(eB).compose(eC).apply("abcdefg"), expected);
	Assert.is(eA.compose(eB.compose(eC)).apply("abcdefg"), expected);
});

test("invert 1", () => {
	const text = "hello world";
	const edit = Edit.builder(text).retain(5).insert("oo").build();
	const inverted = edit.invert();
	Assert.equal(inverted, new Edit([5, "oo", "", 13]));
	Assert.equal(inverted.apply(edit.apply(text)), text);
});

test("invert 2", () => {
	const text = "hello world";
	const edit = Edit.builder(text).retain(1).insert("era").delete(8).build();
	const inverted = edit.invert();
	Assert.equal(inverted, new Edit([1, "era", "ello wor", 6]));
	Assert.equal(inverted.apply(edit.apply(text)), text);
});

test("invert 3", () => {
	const text = "hello world";
	const edit = Edit.builder(text).retain(6).insert("buddy").delete(5).build();
	const inverted = edit.invert();
	Assert.equal(inverted, new Edit([6, "buddy", "world", 11]));
	Assert.equal(inverted.apply(edit.apply(text)), text);
});

test("invert 4", () => {
	const text = "hello world";
	const edit = Edit.builder(text).retain(10).delete(1).build();
	const inverted = edit.invert();
	Assert.equal(inverted, new Edit([10, "", "d", 10]));
	Assert.equal(inverted.apply(edit.apply(text)), text);
});

test("createBuilder empty", () => {
	Assert.equal(Edit.builder("hello world").build(), new Edit([11]));
});

test("createBuilder 1", () => {
	const builder = Edit.builder("hello world");
	builder.retain(5).insert("oo");
	Assert.equal(builder.build(), new Edit([5, "", "oo", 11]));
});

test("createBuilder 2", () => {
	const builder = Edit.builder("hello world");
	builder.retain(1).insert("era").delete(8);
	Assert.equal(builder.build(), new Edit([1, "ello wor", "era", 11]));
});

test("createBuilder 3", () => {
	const builder = Edit.builder("hello world");
	builder.retain(1).insert("era").delete(8);
	Assert.equal(builder.build(), new Edit([1, "ello wor", "era", 11]));
});

test("createBuilder 4", () => {
	const builder = Edit.builder("hello world");
	builder.retain(10).delete(1);
	Assert.equal(builder.build(), new Edit([10, "d", "", 11]));
});

test("createBuilder compose", () => {
	const editA = Edit.builder("hello world").insert("je").delete(2).build();
	const editB = Edit.builder("jello world").retain(5).delete(6).build();
	Assert.equal(
		editA.compose(editB),
		new Edit([0, "h", "j", 5, " world", "", 11]),
	);
});

// Validation tests
test("validation: empty array", () => {
	Assert.throws(() => new Edit([]), /Edit parts cannot be empty/);
});

test("validation: wrong length", () => {
	Assert.throws(() => new Edit([1, 2]), /Edit parts length 2 is invalid/);
});

test("validation: final position not number", () => {
	Assert.throws(() =>
		new Edit(["not a number"]), /Single-element edit must be a number/);
});

test("validation: negative final position", () => {
	Assert.throws(() => new Edit([-1]), /Final position cannot be negative/);
});

test("validation: position not number", () => {
	Assert.throws(() =>
		new Edit([
			"not a number",
			"del",
			"ins",
			5,
		]), /Position at index 0 must be a number/);
});

test("validation: deleted not string", () => {
	Assert.throws(() =>
		new Edit([1, 2, "ins", 5]), /Deleted at index 1 must be a string/);
});

test("validation: inserted not string", () => {
	Assert.throws(() =>
		new Edit([1, "del", 3, 5]), /Inserted at index 2 must be a string/);
});

test("validation: negative position", () => {
	Assert.throws(() =>
		new Edit([
			-1,
			"del",
			"ins",
			5,
		]), /Position -1 at index 0 cannot be negative/);
});

test("validation: positions not strictly increasing", () => {
	Assert.throws(() =>
		new Edit([
			1,
			"a",
			"b",
			2,
			"c",
			"d",
			5,
		]), /Position 2 at index 3 must be > previous end position 2/);
});

test("validation: deletion exceeds next position", () => {
	Assert.throws(() =>
		new Edit([
			1,
			"abc",
			"x",
			3,
			"y",
			"z",
			5,
		]), /Deletion at position 1 extends to 4, exceeding next position 3/);
});

test("validation: deletion exceeds final position", () => {
	Assert.throws(() =>
		new Edit([
			1,
			"toolong",
			"ins",
			5,
		]), /Deletion at position 1 extends to 8, exceeding final position 5/);
});

test("validation: valid empty edit", () => {
	// Should not throw
	const edit = new Edit([5]);
	Assert.is(edit.parts.length, 1);
});

test("validation: valid single operation", () => {
	// Should not throw
	const edit = new Edit([1, "del", "ins", 5]);
	Assert.is(edit.parts.length, 4);
});

test("validation: valid multiple operations", () => {
	// Should not throw
	const edit = new Edit([1, "a", "b", 3, "c", "d", 5]);
	Assert.is(edit.parts.length, 7);
});

test("validation: valid operations with gaps", () => {
	// Should not throw
	const edit = new Edit([1, "a", "b", 5, "c", "d", 10]);
	Assert.is(edit.parts.length, 7);
});

test("validation: valid adjacent operations", () => {
	// Should not throw - operations touch but don't overlap
	const edit = new Edit([1, "ab", "x", 4, "cd", "y", 6]);
	Assert.is(edit.parts.length, 7);
});

test("transform: concurrent insertions at different positions", () => {
	const text = "hello world";
	const left = new Edit([5, "", "oo", 11]);
	const right = new Edit([11, "", "!", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: concurrent deletions at different positions", () => {
	const text = "hello world";
	const left = new Edit([1, "ell", "", 11]);
	const right = new Edit([5, " wor", "", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: overlapping deletions", () => {
	const text = "hello world";
	const left = new Edit([2, "llo", "", 11]);
	const right = new Edit([4, "o ", "", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: insert vs delete at same position", () => {
	const text = "hello world";
	const left = new Edit([5, "", "ooo", 11]);
	const right = new Edit([5, " wor", "", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: both identity", () => {
	const text = "hello";
	const left = new Edit([5]);
	const right = new Edit([5]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: one identity", () => {
	const text = "hello world";
	const left = new Edit([5, "", "oo", 11]);
	const right = new Edit([11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: concurrent insertions at same position", () => {
	const text = "hello";
	const left = new Edit([5, "", " world", 5]);
	const right = new Edit([5, "", "!", 5]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: replace same region", () => {
	const text = "hello world";
	const left = new Edit([6, "world", "earth", 11]);
	const right = new Edit([6, "world", "mars", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: delete all vs insert", () => {
	const text = "abc";
	const left = new Edit([0, "abc", "", 3]);
	const right = new Edit([1, "", "X", 3]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: multiple operations", () => {
	const text = "hello world";
	const left = new Edit([0, "h", "H", 5, " ", "_", 11]);
	const right = new Edit([6, "world", "WORLD", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: fully overlapping deletion", () => {
	const text = "hello world";
	const left = new Edit([5, " world", "", 11]);
	const right = new Edit([5, " world", "", 11]);
	const [lPrime, rPrime] = left.transform(right);
	const resultLR = rPrime.apply(left.apply(text));
	const resultRL = lPrime.apply(right.apply(text));
	Assert.is(resultLR, resultRL);
	Assert.is(resultLR, "hello");
});

test("transform: subset deletion", () => {
	const text = "hello world";
	const left = new Edit([2, "llo wor", "", 11]);
	const right = new Edit([4, "o w", "", 11]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: insert at start", () => {
	const text = "hello";
	const left = new Edit([0, "", "A", 5]);
	const right = new Edit([0, "", "B", 5]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: delete everything, both sides", () => {
	const text = "abc";
	const left = new Edit([0, "abc", "", 3]);
	const right = new Edit([0, "abc", "", 3]);
	const [lPrime, rPrime] = left.transform(right);
	const resultLR = rPrime.apply(left.apply(text));
	const resultRL = lPrime.apply(right.apply(text));
	Assert.is(resultLR, resultRL);
	Assert.is(resultLR, "");
});

test("transform: replace with different lengths", () => {
	const text = "abc";
	const left = new Edit([0, "abc", "ABCDEF", 3]);
	const right = new Edit([0, "abc", "X", 3]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: adjacent non-overlapping operations", () => {
	const text = "abcdef";
	const left = new Edit([0, "abc", "", 6]);
	const right = new Edit([3, "def", "", 6]);
	const [lPrime, rPrime] = left.transform(right);
	const resultLR = rPrime.apply(left.apply(text));
	const resultRL = lPrime.apply(right.apply(text));
	Assert.is(resultLR, resultRL);
	Assert.is(resultLR, "");
});

test("transform: empty base document", () => {
	const text = "";
	const left = new Edit([0, "", "hello", 0]);
	const right = new Edit([0, "", "world", 0]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply(text)), lPrime.apply(right.apply(text)));
});

test("transform: convergence with compose", () => {
	const text = "hello world";
	const left = new Edit([5, "", "oo", 11]);
	const right = new Edit([6, "world", "earth", 11]);
	const [lPrime, rPrime] = left.transform(right);
	const pathLR = left.compose(rPrime);
	const pathRL = right.compose(lPrime);
	Assert.is(pathLR.apply(text), pathRL.apply(text));
});

test("transform: left priority for same-position inserts", () => {
	const text = "ab";
	const left = new Edit([1, "", "X", 2]);
	const right = new Edit([1, "", "Y", 2]);
	const [_lPrime, rPrime] = left.transform(right);
	const result = rPrime.apply(left.apply(text));
	Assert.is(result, "aXYb");
});

test("transform: swapping arguments swaps priority", () => {
	const text = "ab";
	const left = new Edit([1, "", "X", 2]);
	const right = new Edit([1, "", "Y", 2]);
	// left.transform(right): left gets priority
	const [_lp1, rp1] = left.transform(right);
	Assert.is(rp1.apply(left.apply(text)), "aXYb");
	// right.transform(left): right gets priority
	const [_rp2, lp2] = right.transform(left);
	Assert.is(lp2.apply(right.apply(text)), "aYXb");
});

test("transform: same-position inserts on empty base", () => {
	const left = new Edit([0, "", " ", 0]);
	const right = new Edit([0, "", "!", 0]);
	const [lPrime, rPrime] = left.transform(right);
	Assert.is(rPrime.apply(left.apply("")), " !");
	Assert.is(lPrime.apply(right.apply("")), " !");
	// swapped: right gets priority
	const [rPrime2, lPrime2] = right.transform(left);
	Assert.is(lPrime2.apply(right.apply("")), "! ");
	Assert.is(rPrime2.apply(left.apply("")), "! ");
});

test("normalize + transform: append doesn't protect base from deletion", () => {
	// Normalized: retain "abc", insert "d" -- doesn't own "abc"
	// Raw: replace "abc" with "abcd" -- claims ownership of "abc"
	const base = "abc";
	const right = new Edit([0, "abc", "", 3]);

	const leftNorm = Edit.diff(base, "abcd");
	const [_lPn, rPn] = leftNorm.transform(right);
	Assert.is(rPn.apply(leftNorm.apply(base)), "d");

	const leftRaw = new Edit([0, "abc", "abcd", 3]);
	const [_lPr, rPr] = leftRaw.transform(right);
	Assert.is(rPr.apply(leftRaw.apply(base)), "abcd");
});

test("normalize + transform: prepend doesn't protect base from deletion", () => {
	const base = "abc";
	const right = new Edit([0, "abc", "", 3]);

	const leftNorm = Edit.diff(base, "xabc");
	const [_lPn, rPn] = leftNorm.transform(right);
	Assert.is(rPn.apply(leftNorm.apply(base)), "x");

	const leftRaw = new Edit([0, "abc", "xabc", 3]);
	const [_lPr, rPr] = leftRaw.transform(right);
	Assert.is(rPr.apply(leftRaw.apply(base)), "xabc");
});

test("normalize + transform: interior insert doesn't protect surrounding text", () => {
	// Normalized: retain "ab", insert "-", retain "cd" -- right's deletion
	// [1,3) removes "b" and "c" around the insert, and "-" survives
	// Raw: replace "bc" with "b-c" -- claims ownership of "b" and "c"
	const base = "abcd";
	const right = new Edit([1, "bc", "", 4]);

	const leftNorm = Edit.diff(base, "ab-cd");
	const [_lPn, rPn] = leftNorm.transform(right);
	Assert.is(rPn.apply(leftNorm.apply(base)), "a-d");

	const leftRaw = new Edit([1, "bc", "b-c", 4]);
	const [_lPr, rPr] = leftRaw.transform(right);
	Assert.is(rPr.apply(leftRaw.apply(base)), "ab-cd");
});

test("transform interior: insert interior to deletion survives", () => {
	// left inserts "-" at 2, right deletes "bc" at [1,3)
	// position 2 is interior to [1,3) -- the insert is kept
	const base = "abcd";
	const left = new Edit([2, "", "-", 4]);
	const right = new Edit([1, "bc", "", 4]);
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, "a-d");
	Assert.is(lPrime.apply(right.apply(base)), "a-d");
});

test("transform interior: insert at deletion start boundary survives", () => {
	// left inserts "X" at 1, right deletes "bc" at [1,3)
	// position 1 == start of [1,3) -- not interior, survives
	const base = "abcd";
	const left = new Edit([1, "", "X", 4]);
	const right = new Edit([1, "bc", "", 4]);
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, "aXd");
	Assert.is(lPrime.apply(right.apply(base)), "aXd");
});

test("transform interior: insert at deletion end boundary survives", () => {
	// left inserts "X" at 3, right deletes "bc" at [1,3)
	// position 3 == end of [1,3) -- not interior, survives
	const base = "abcd";
	const left = new Edit([3, "", "X", 4]);
	const right = new Edit([1, "bc", "", 4]);
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, "aXd");
	Assert.is(lPrime.apply(right.apply(base)), "aXd");
});

test("transform interior: insert at start of string survives total deletion", () => {
	// left inserts "X" at 0, right deletes all [0,3)
	// position 0 is not > 0 -- not interior, survives
	const base = "abc";
	const left = new Edit([0, "", "X", 3]);
	const right = new Edit([0, "abc", "", 3]);
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, "X");
	Assert.is(lPrime.apply(right.apply(base)), "X");
});

test("transform interior: insert at end of string survives total deletion", () => {
	// left inserts "X" at 3, right deletes all [0,3)
	// position 3 == baseLength -- not interior, survives
	const base = "abc";
	const left = new Edit([3, "", "X", 3]);
	const right = new Edit([0, "abc", "", 3]);
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, "X");
	Assert.is(lPrime.apply(right.apply(base)), "X");
});

test("transform interior: both sides have interior inserts", () => {
	// left: delete [0,3), insert "X" at 4 (interior to right's [3,6))
	// right: delete [3,6), insert "Y" at 2 (interior to left's [0,3))
	// both inserts are kept
	const base = "abcdef";
	const left = new Edit([0, "abc", "", 4, "", "X", 6]);
	const right = new Edit([2, "", "Y", 3, "def", "", 6]);
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, "YX");
	Assert.is(lPrime.apply(right.apply(base)), "YX");
});

test("transform interior: boundary inserts survive", () => {
	const base = "abcdef";
	const left = new Edit([0, "", "X", 3, "def", "", 6]);
	const right = new Edit([3, "", "Y", 6]);
	// X at 0: not interior, Y at 3: start boundary -- both survive
	const [lPrime, rPrime] = left.transform(right);
	const converged = rPrime.apply(left.apply(base));
	Assert.is(converged, lPrime.apply(right.apply(base)));
	Assert.is(converged, "XabcY");
});

// Surrogate pairs: characters outside the Basic Multilingual Plane, such as
// most emoji, take two UTF-16 code units. An edit must not separate them.

test("diff does not split a surrogate pair which shares its first half", () => {
	// 😀 is \ud83d\ude00 and 😁 is \ud83d\ude01.
	Assert.equal(Edit.diff("😀", "😁").parts, [0, "😀", "😁", 2]);
	Assert.equal(Edit.diff("a😀b", "a😁b").parts, [1, "😀", "😁", 4]);
});

test("diff does not split a surrogate pair which shares its second half", () => {
	// 😀 is \ud83d\ude00 and 🨀 is \ud83e\ude00.
	Assert.equal(Edit.diff("😀", "🨀").parts, [0, "😀", "🨀", 2]);
	Assert.equal(Edit.diff("a😀b", "a🨀b").parts, [1, "😀", "🨀", 4]);
});

test("diff does not split a surrogate pair when inserting or deleting", () => {
	Assert.equal(Edit.diff("😀", "😀😁").parts, [2, "", "😁", 2]);
	Assert.equal(Edit.diff("😀😁", "😀").parts, [2, "😁", "", 4]);
	Assert.equal(Edit.diff("😁", "😀😁").parts, [0, "", "😀", 2]);
	Assert.equal(Edit.diff("x😀", "x😁😀").parts, [1, "", "😁", 3]);
});

test("diff does not split a surrogate pair with a hint inside a run", () => {
	// The hint points between the halves of the second 😀.
	Assert.equal(Edit.diff("😀😀", "😀😀😀", 3).parts, [2, "", "😀", 4]);
});

// Without a hint, a diff is the smallest edit by lines and then by words.

const changes = (edit: Edit) =>
	edit
		.operations()
		.filter((op) => op.type !== "retain")
		.map((op) => (op.type === "delete" ? "-" : "+") + (op as any).value);

test("diff leaves alone what stayed the same between two changes", () => {
	const before = "import a\n\nfunction one() {\n  return 1;\n}\n\nexport one;\n";
	const after = "import b\n\nfunction one() {\n  return 1;\n}\n\nexport two;\n";
	const edit = Edit.diff(before, after);
	Assert.is(edit.apply(before), after);
	Assert.equal(changes(edit), ["-a", "+b", "-one", "+two"]);
});

test("diff changes whole words, not the letters they share", () => {
	Assert.equal(changes(Edit.diff("The committee met", "A manager met")), [
		"-The",
		"+A",
		"-committee",
		"+manager",
	]);
	// A word which changed in part changes in part.
	Assert.equal(changes(Edit.diff("a cat, a dog", "a cart, a dig")), [
		"+r",
		"-o",
		"+i",
	]);
});

test("diff takes each character as a word where there are no spaces", () => {
	Assert.equal(changes(Edit.diff("今日は雨です。寒い。", "昨日は雪です。寒い。")), [
		"-今",
		"+昨",
		"-雨",
		"+雪",
	]);
});

test("diff finds lines inserted and deleted in different places", () => {
	const before = "a\nb\nc\nd\ne\n";
	Assert.equal(changes(Edit.diff(before, "a\nx\nb\nc\ne\n")), ["+x\n", "-d\n"]);
	Assert.equal(changes(Edit.diff("\na b", "x\na c")), ["+x", "-b", "+c"]);
});

test("diff indents every line without replacing any", () => {
	// Indented lines can equal what used to be other lines.
	const before = "{\n\tif {\n\t\tx\n\t}\n\tif {\n\t\ty\n\t}\n}\n".repeat(200);
	const after = before.replace(/^/gm, "\t").slice(0, -1);
	const edit = Edit.diff(before, after);
	Assert.is(edit.apply(before), after);
	Assert.is(edit.deleted, "");
	Assert.is(edit.inserted, "\t".repeat(1600));
});

test("diff with a hint replaces a single range", () => {
	// Pasted over a selection, all of the text is new.
	Assert.equal(Edit.diff("a cat, a dog", "one cat, one dog", 0).parts, [
		0,
		"a cat, a",
		"one cat, one",
		12,
	]);
	Assert.equal(Edit.diff("aaaa", "aaaaa", 2).parts, [2, "", "a", 4]);
});

test("diff: random texts", () => {
	let seed = 1;
	const random = (n: number) =>
		(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % 65521 % n;
	const tokens = [
		"a",
		"cat",
		" ",
		"\n",
		"\t",
		"😀",
		"😁",
		"🨀",
		"日",
		"\ud83d",
		".",
	];
	const text = (n: number) =>
		Array.from({length: random(n)}, () => tokens[random(tokens.length)])
			.join("");
	for (let i = 0; i < 5000; i++) {
		// A few are long enough to be done in parts.
		const size = i % 500 ? 30 : 4000;
		const before = text(size);
		const at = random(before.length + 1);
		const after = i % 3
			? before.slice(0, at) + text(5) + before.slice(at + random(9)) + text(3)
			: text(size);
		const edit = Edit.diff(before, after);
		const single = Edit.diff(before, after, 0);
		Assert.is(edit.apply(before), after);
		Assert.is(single.apply(before), after);
		Assert.is(edit.invert().apply(after), before);
		Assert.ok(
			edit.inserted.length + edit.deleted.length <=
				single.inserted.length + single.deleted.length,
		);
	}
});

test("normalize does not split a surrogate pair", () => {
	Assert.equal(new Edit([0, "😀", "😁", 2]).normalize().parts, [0, "😀", "😁", 2]);
	Assert.equal(new Edit([0, "a😀b", "a😁b", 4]).normalize().parts, [
		1,
		"😀",
		"😁",
		4,
	]);
	Assert.equal(new Edit([0, "😀", "🨀", 2]).normalize().parts, [0, "😀", "🨀", 2]);
});

test("transform keeps surrogate pairs whole when one is replaced and deleted", () => {
	const base = "😀";
	const replace = Edit.diff(base, "😁");
	const remove = Edit.diff(base, "");
	const [replace1, remove1] = replace.transform(remove);
	const result = replace1.apply(remove.apply(base));
	Assert.is(result, remove1.apply(replace.apply(base)));
	Assert.ok(result === "" || result === "😁", JSON.stringify(result));
});

test("transform keeps surrogate pairs whole when one is replaced twice", () => {
	const base = "😀";
	const a = Edit.diff(base, "😁");
	const b = Edit.diff(base, "😂");
	const [a1, b1] = a.transform(b);
	const result = a1.apply(b.apply(base));
	Assert.is(result, b1.apply(a.apply(base)));
	Assert.is(result, "😁😂");
});

test("transform interior: result does not depend on how a deletion is grouped", () => {
	// right deletes "bc" either as one edit or as "b" then "c". Either way
	// the "X" which left typed between them survives.
	const base = "abcd";
	const left = new Edit([2, "", "X", 4]);
	const right1 = new Edit([1, "b", "", 4]);
	const right2 = new Edit([1, "c", "", 3]);
	const right = right1.compose(right2);
	const [whole] = left.transform(right);
	const [left1] = left.transform(right1);
	const [left2] = left1.transform(right2);
	Assert.is(whole.apply(right.apply(base)), "aXd");
	Assert.is(left2.apply(right2.apply(right1.apply(base))), "aXd");
});

test.run();
