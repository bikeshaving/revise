import fc from "fast-check";
import {suite} from "uvu";
import * as Assert from "uvu/assert";

import * as Subseq from "../src/internal/subseq.js";

const test = suite("Subseq");

test("measure", () => {
	const s = [10, 5, 8, 4, 4];
	Assert.equal(Subseq.measure(s), {
		length: 31,
		excludedLength: 22,
		includedLength: 9,
	});
});

test("complement of empty", () => {
	Assert.equal(Subseq.complement([]), []);
	Assert.equal(Subseq.align(Subseq.complement([]), []), []);
});

test("union empty", () => {
	const s = [0, 4, 4];
	const t = [8];
	Assert.equal(Subseq.union(s, t), s);
});

test("union complex", () => {
	const s = [0, 2, 2, 2];
	const t = [1, 2, 2, 1];
	Assert.equal(Subseq.union(s, t), [0, 3, 1, 2]);
});

test("intersection empty", () => {
	const s = [0, 4, 4];
	const t = [8];
	Assert.equal(Subseq.intersection(s, t), [8]);
});

test("intersection complex", () => {
	const s = [0, 2, 2, 2];
	const t = [1, 2, 2, 1];
	Assert.equal(Subseq.intersection(s, t), [1, 1, 3, 1]);
});

test("difference simple", () => {
	const s = [0, 8];
	const t = [0, 4, 4];
	Assert.equal(Subseq.difference(s, t), [4, 4]);
});

test("difference complex", () => {
	const s = [0, 2, 2, 2];
	const t = [1, 1, 1, 1, 1, 1];
	Assert.equal(Subseq.difference(s, t), [0, 1, 3, 1, 1]);
});

test("expand empty", () => {
	const s = [8];
	const t = [4, 2, 4, 2];
	Assert.equal(Subseq.expand(s, t), [12]);
});

test("expand start", () => {
	const s = [0, 8];
	const t = [0, 4, 8];
	Assert.equal(Subseq.expand(s, t), [4, 8]);
});

test("expand middle", () => {
	const s = [2, 4, 2];
	const t = [2, 4, 6];
	Assert.equal(Subseq.expand(s, t), [6, 4, 2]);
});

test("expand end", () => {
	const s = [2, 4, 2];
	const t = [6, 4, 2];
	Assert.equal(Subseq.expand(s, t), [2, 4, 6]);
});

test("expand and shrink", () => {
	const s = [4, 4, 6, 5, 3];
	const t = [10, 5, 8, 4, 4];
	const expanded = [4, 4, 11, 4, 4, 1, 3];
	Assert.equal(Subseq.expand(s, t), expanded);
	Assert.equal(Subseq.shrink(expanded, t), s);
});

test("segments", () => {
	Assert.equal(Subseq.segments([]), []);
	Assert.equal(Subseq.segments([3]), [[3, false]]);
	Assert.equal(Subseq.segments([0, 3]), [[3, true]]);
	Assert.equal(Subseq.segments([1, 2, 3]), [[1, false], [2, true], [3, false]]);
	Assert.equal(Subseq.segments([0, 2, 3, 1]), [
		[2, true],
		[3, false],
		[1, true],
	]);
});

test("expand and align simple", () => {
	const s = [4, 3];
	const t = [2, 2, 5];
	const expanded = [6, 3];
	const union = [2, 2, 2, 3];
	Assert.equal(Subseq.expand(s, t), expanded);
	Assert.equal(Subseq.union(Subseq.expand(s, t), t), union);

	Assert.equal(Subseq.align(Subseq.expand(s, t), t), [
		[2, false, false],
		[2, false, true],
		[2, false, false],
		[3, true, false],
	]);
});

test("expand and align append", () => {
	const s = [0, 6, 5];
	const t = [11, 4];
	const expanded = [0, 6, 9];
	const union = [0, 6, 5, 4];
	Assert.equal(Subseq.expand(s, t), expanded);
	Assert.equal(Subseq.union(Subseq.expand(s, t), t), union);
	Assert.equal(Subseq.align(Subseq.expand(s, t), t), [
		[6, true, false],
		[5, false, false],
		[4, false, true],
	]);
});

test("interleave error when mismatched 1", () => {
	const s = [5, 1];
	const t = [0, 1, 4];
	Assert.throws(() => {
		Subseq.interleave(s, t);
	});
});

test("interleave error when mismatched 2", () => {
	const s = [12];
	const t = [11];
	Assert.throws(() => {
		Subseq.interleave(s, t);
	});
});

test("interleave empty 1", () => {
	// =++=======
	const s = [1, 2, 7];
	// ========
	const t = [8];
	// ==========
	const t1 = [10];
	Assert.equal(Subseq.interleave(s, t), [s, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s]);
});

test("interleave empty 2", () => {
	// =====+======+
	const s = [5, 1, 6, 1];
	// ===========
	const t = [11];
	// =============
	const t1 = [13];
	Assert.equal(Subseq.interleave(s, t), [s, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s]);
});

test("interleave simple 1", () => {
	// +=    ====
	const s = [0, 1, 5];
	//  =****====
	const t = [1, 4, 4];
	// +=****====
	const s1 = [0, 1, 9];
	const t1 = [2, 4, 4];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	// +=****====
	Assert.equal(Subseq.interleave(t, s), [t1, s1]);
});

test("interleave simple 2", () => {
	// ++=    ===
	const s = [0, 2, 4];
	//   =****===
	const t = [1, 4, 3];
	// ++=****===
	const s1 = [0, 2, 8];
	const t1 = [3, 4, 3];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s1]);
});

test("interleave simple 3", () => {
	//  =++++====
	const s = [1, 4, 4];
	// *=    ====
	const t = [0, 1, 5];
	// *=++++====
	const s1 = [2, 4, 4];
	const t1 = [0, 1, 9];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s1]);
});

test("interleave simple 4", () => {
	// ==    ==++
	const s = [4, 2];
	// ==****==
	const t = [2, 4, 2];
	// ==****==++
	const s1 = [8, 2];
	const t1 = [2, 4, 4];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s1]);
});

test("interleave simple 5", () => {
	// =   =++===
	const s = [2, 2, 3];
	// =***=  ===
	const t = [1, 3, 4];
	// =***=++===
	const s1 = [5, 2, 3];
	const t1 = [1, 3, 6];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s1]);
});

test("interleave simple 6", () => {
	//   =++++===
	const s = [1, 4, 3];
	// **=    ===
	const t = [0, 2, 4];
	// **=++++===
	const s1 = [3, 4, 3];
	const t1 = [0, 2, 8];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	Assert.equal(Subseq.interleave(t, s), [t1, s1]);
});

test("interleave overlapping 1", () => {
	// +++====+
	const s = [0, 3, 4, 1];
	// ***====
	const t = [0, 3, 4];
	// 12345678901
	// +++***====+
	const s1 = [0, 3, 7, 1];
	const t1 = [3, 3, 5];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	// ***+++====+
	const s2 = [3, 3, 4, 1];
	const t2 = [0, 3, 8];
	Assert.equal(Subseq.interleave(t, s), [t2, s2]);
});

test("interleave overlapping 2", () => {
	// ==++  ====
	const s = [2, 2, 4];
	// ==**  ====
	const t = [2, 2, 4];
	// ==++**====
	const s1 = [2, 2, 6];
	const t1 = [4, 2, 4];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	// ==**++====
	const s2 = [4, 2, 4];
	const t2 = [2, 2, 6];
	Assert.equal(Subseq.interleave(t, s), [t2, s2]);
});

test("interleave overlapping 3", () => {
	// ==++++  ==
	const s = [2, 4, 2];
	// ==**    ==
	const t = [2, 2, 2];
	// ==++++**==
	const s1 = [2, 4, 4];
	const t1 = [6, 2, 2];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	// ==**++++==
	const s2 = [4, 4, 2];
	const t2 = [2, 2, 6];
	Assert.equal(Subseq.interleave(t, s), [t2, s2]);
});

test("interleave complex 1", () => {
	// +=++ =+==
	const s = [0, 1, 1, 2, 1, 1, 2];
	//  =*  = ==*
	const t = [1, 1, 3, 1];
	// +=++*=+==*
	const s1 = [0, 1, 1, 2, 2, 1, 3];
	const t1 = [4, 1, 4, 1];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	// +=*++=+==*
	const s2 = [0, 1, 2, 2, 1, 1, 3];
	const t2 = [2, 1, 6, 1];
	Assert.equal(Subseq.interleave(t, s), [t2, s2]);
});

test("complex 2", () => {
	//     =====      ======++++
	const s = [11, 4];
	// ****=====******======*
	const t = [0, 4, 5, 6, 6, 1];
	// ****=====******======++++*
	const s1 = [21, 4, 1];
	const t1 = [0, 4, 5, 6, 10, 1];
	Assert.equal(Subseq.interleave(s, t), [s1, t1]);
	// ****=====******======*++++
	const s2 = [22, 4];
	const t2 = [0, 4, 5, 6, 6, 1, 4];
	Assert.equal(Subseq.interleave(t, s), [t2, s2]);
});

test("contains basic", () => {
	const s = [0, 100];
	Assert.is(Subseq.contains(s, 0), true);
	Assert.is(Subseq.contains(s, 99), true);
});

test("contains out of range", () => {
	const s = [0, 100];
	Assert.is(Subseq.contains(s, -1000), false);
	Assert.is(Subseq.contains(s, -1), false);
	Assert.is(Subseq.contains(s, 100), false);
	Assert.is(Subseq.contains(s, 1000), false);
});

test("contains complex", () => {
	const s = [4, 3, 2, 3, 4];
	const expected = [
		false,
		false,
		false,
		false,
		true,
		true,
		true,
		false,
		false,
		true,
		true,
		true,
		false,
		false,
		false,
		false,
	];

	for (let i = -1; i < expected.length + 1; i++) {
		Assert.equal(Subseq.contains(s, i), expected[i] || false);
	}
});

// --- mask ---

test("mask: insert interior to inclusion run is marked", () => {
	// subseq1: [2, 1, 2] — insert at excluded-offset 2
	// subseq2: [1, 2, 1] — inclusion run [1, 3)
	// Offset 2 is interior to [1, 3) → marked
	Assert.equal(Subseq.mask([2, 1, 2], [1, 2, 1]), [2, 1, 2]);
});

test("mask: insert at inclusion run start boundary is not marked", () => {
	// subseq1: [1, 1, 3] — insert at excluded-offset 1
	// subseq2: [1, 2, 1] — inclusion run [1, 3)
	// Offset 1 == start → not interior
	Assert.equal(Subseq.mask([1, 1, 3], [1, 2, 1]), [5]);
});

test("mask: insert at inclusion run end boundary is not marked", () => {
	// subseq1: [3, 1, 1] — insert at excluded-offset 3
	// subseq2: [1, 2, 1] — inclusion run [1, 3)
	// Offset 3 == end → not interior
	Assert.equal(Subseq.mask([3, 1, 1], [1, 2, 1]), [5]);
});

test("mask: insert at offset 0 is not marked", () => {
	// subseq1: [0, 1, 3] — insert at excluded-offset 0
	// subseq2: [0, 3] — inclusion run [0, 3)
	// Offset 0 is not > 0 → not interior
	Assert.equal(Subseq.mask([0, 1, 3], [0, 3]), [4]);
});

test("mask: insert at end of sequence is not marked", () => {
	// subseq1: [3, 1] — insert at excluded-offset 3
	// subseq2: [0, 3] — inclusion run [0, 3), length 3
	// Offset 3 == length → not interior
	Assert.equal(Subseq.mask([3, 1], [0, 3]), [4]);
});

test("mask: no inclusions in subseq2 marks nothing", () => {
	Assert.equal(Subseq.mask([2, 1, 2], [4]), [5]);
});

test("mask: no inclusions in subseq1 marks nothing", () => {
	Assert.equal(Subseq.mask([4], [1, 2, 1]), [4]);
});

test("mask: multiple inserts, some interior", () => {
	// subseq1: [1, 1, 1, 1, 1, 1, 1] — inserts at offsets 1, 2, 3
	// subseq2: [1, 2, 1] — inclusion run [1, 3)
	// Offset 1 == start → not marked
	// Offset 2 interior → marked
	// Offset 3 == end → not marked
	Assert.equal(Subseq.mask([1, 1, 1, 1, 1, 1, 1], [1, 2, 1]), [3, 1, 3]);
});

test("mask: multiple inclusion runs", () => {
	// subseq1: [2, 1, 3, 1, 2] — inserts at offsets 2 and 5
	// subseq2: [1, 2, 2, 2, 1] — runs [1, 3) and [5, 7)
	// Offset 2 interior to [1, 3) → marked
	// Offset 5 interior to [5, 7) → not marked (5 == start)
	Assert.equal(Subseq.mask([2, 1, 3, 1, 2], [1, 2, 2, 2, 1]), [2, 1, 6]);
});

// --- properties ---
//
// A subseq stands for one boolean per element: whether it is included. Each
// function is checked against the same operation on those lists, and every
// result must be well-formed, so that equal lists always give equal subseqs.

function bits(subseq: Subseq.Subseq): boolean[] {
	const result: boolean[] = [];
	for (let i = 0; i < subseq.length; i++) {
		for (let j = 0; j < subseq[i]; j++) result.push(i % 2 === 1);
	}
	return result;
}

function fromBits(bits: boolean[]): Subseq.Subseq {
	const subseq: Subseq.Subseq = [];
	for (const b of bits) Subseq.pushSegment(subseq, 1, b);
	return subseq;
}

/** Only the first run may be empty, and only if there is a second. */
function wellFormed(subseq: Subseq.Subseq): boolean {
	return subseq.every((n, i) => n > 0 || (i === 0 && subseq.length > 1));
}

function check(subseq: Subseq.Subseq, expected: boolean[]): void {
	Assert.equal(bits(subseq), expected);
	Assert.ok(wellFormed(subseq), `not well-formed: [${subseq}]`);
}

const anyBits = fc.array(fc.boolean(), {maxLength: 24});
const pairBits =
	fc.array(fc.tuple(fc.boolean(), fc.boolean()), {maxLength: 24});

/** Two lists with as many trues in `into` as `of` has elements, for expand. */
const expandBits = anyBits.chain((of) => fc
	.array(fc.nat({max: 2}), {minLength: of.length + 1, maxLength: of.length + 1})
	.map((gaps) => {
		const into: boolean[] = [];
		gaps.forEach((gap, i) => {
			for (let j = 0; j < gap; j++) into.push(true);
			if (i < of.length) into.push(false);
		});
		return {of, into};
	}));

test("properties: pushSegment appends, and measure counts", () => {
	fc.assert(
		fc.property(anyBits, fc.nat({max: 4}), fc.boolean(), (b, n, included) => {
			const subseq = fromBits(b);
			check(subseq, b);
			Assert.equal(Subseq.measure(subseq), {
				length: b.length,
				includedLength: b.filter((x) => x).length,
				excludedLength: b.filter((x) => !x).length,
			});
			Subseq.pushSegment(subseq, n, included);
			check(subseq, [...b, ...Array(n).fill(included)]);
		}),
	);
});

test("properties: complement, segments and align", () => {
	fc.assert(
		fc.property(pairBits, (pairs) => {
			const a = fromBits(pairs.map(([x]) => x));
			const b = fromBits(pairs.map(([, y]) => y));
			check(Subseq.complement(a), bits(a).map((x) => !x));
			const segments = Subseq.segments(a);
			Assert.equal(segments.flatMap(([n, x]) => Array(n).fill(x)), bits(a));
			Assert.ok(
				segments.every(
					([n], i) => n > 0 && (!i || segments[i - 1][1] !== segments[i][1]),
				),
			);
			Assert.equal(
				Subseq.align(a, b).flatMap(([n, x, y]) => Array(n).fill([x, y])),
				pairs,
			);
		}),
	);
});

test("properties: union, intersection, difference and shrink", () => {
	fc.assert(
		fc.property(pairBits, (pairs) => {
			const a = fromBits(pairs.map(([x]) => x));
			const b = fromBits(pairs.map(([, y]) => y));
			check(Subseq.union(a, b), pairs.map(([x, y]) => x || y));
			check(Subseq.intersection(a, b), pairs.map(([x, y]) => x && y));
			check(Subseq.difference(a, b), pairs.map(([x, y]) => x && !y));
			check(Subseq.shrink(a, b), pairs.filter(([, y]) => !y).map(([x]) => x));
		}),
	);
});

test("properties: expand puts excluded elements where the second includes", () => {
	fc.assert(
		fc.property(expandBits, ({of, into}) => {
			const expected: boolean[] = [];
			let i = 0;
			for (const y of into) expected.push(y ? false : of[i++]);
			check(Subseq.expand(fromBits(of), fromBits(into)), expected);
			// shrink undoes expand
			check(
				Subseq.shrink(
					Subseq.expand(fromBits(of), fromBits(into)),
					fromBits(into),
				),
				of,
			);
		}),
	);
});

test("properties: interleave puts the first's inclusions first", () => {
	// Two subseqs with the same excluded elements, each including runs among them.
	const both = fc.array(fc.tuple(fc.nat({max: 2}), fc.nat({max: 2})), {
		minLength: 1,
		maxLength: 12,
	});
	fc.assert(
		fc.property(both, (gaps) => {
			const a: boolean[] = [];
			const b: boolean[] = [];
			const r1: boolean[] = [];
			const r2: boolean[] = [];
			gaps.forEach(([n, m], i) => {
				for (let j = 0; j < n; j++) {
					a.push(true);
					r1.push(true);
					r2.push(false);
				}
				for (let j = 0; j < m; j++) {
					b.push(true);
					r1.push(false);
					r2.push(true);
				}
				if (i < gaps.length - 1) {
					a.push(false);
					b.push(false);
					r1.push(false);
					r2.push(false);
				}
			});
			const [s1, s2] = Subseq.interleave(fromBits(a), fromBits(b));
			check(s1, r1);
			check(s2, r2);
		}),
	);
});

test.run();
