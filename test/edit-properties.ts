import {suite} from "uvu";
import * as Assert from "uvu/assert";
import fc from "fast-check";
import {Edit, factor, synthesize} from "../src/edit";

const test = suite("Edit properties");

/**
 * Arbitrary that generates a random Edit against a given base string.
 * Tracks remaining base characters to ensure valid edits.
 */
function arbitraryEdit(base: string): fc.Arbitrary<Edit> {
	// Generate a list of operations as data, then build the edit
	const op = fc.oneof(
		fc.record({
			type: fc.constant("retain" as const),
			length: fc.integer({min: 1, max: 10}),
		}),
		fc.record({
			type: fc.constant("insert" as const),
			value: fc.string({minLength: 1, maxLength: 8}),
		}),
		fc.record({
			type: fc.constant("delete" as const),
			length: fc.integer({min: 1, max: 10}),
		}),
	);

	return fc.array(op, {minLength: 0, maxLength: 8}).map((ops) => {
		const builder = Edit.builder(base);
		let remaining = base.length;
		for (const o of ops) {
			switch (o.type) {
				case "retain": {
					const len = Math.min(o.length, remaining);
					if (len > 0) {
						builder.retain(len);
						remaining -= len;
					}
					break;
				}
				case "insert":
					builder.insert(o.value);
					break;
				case "delete": {
					const len = Math.min(o.length, remaining);
					if (len > 0) {
						builder.delete(len);
						remaining -= len;
					}
					break;
				}
			}
		}
		return builder.build();
	});
}

/** Arbitrary that generates a base string and two concurrent edits. */
function arbitraryConcurrentEdits(): fc.Arbitrary<{base: string; editA: Edit; editB: Edit}> {
	return fc.string({minLength: 0, maxLength: 20}).chain((base) =>
		fc.tuple(arbitraryEdit(base), arbitraryEdit(base)).map(([editA, editB]) => ({
			base,
			editA,
			editB,
		})),
	);
}

test("transform convergence (TP1)", () => {
	fc.assert(
		fc.property(arbitraryConcurrentEdits(), ({base, editA, editB}) => {
			const [aPrime, bPrime] = editA.transform(editB);
			const resultAB = bPrime.apply(editA.apply(base));
			const resultBA = aPrime.apply(editB.apply(base));
			Assert.is(resultAB, resultBA);
		}),
		{numRuns: 2000},
	);
});

test("transform with compose convergence", () => {
	fc.assert(
		fc.property(arbitraryConcurrentEdits(), ({base, editA, editB}) => {
			const [aPrime, bPrime] = editA.transform(editB);
			const pathAB = editA.compose(bPrime);
			const pathBA = editB.compose(aPrime);
			Assert.is(pathAB.apply(base), pathBA.apply(base));
		}),
		{numRuns: 2000},
	);
});

test("transform identity: transform(id, B) produces convergent results", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const identity = new Edit([base.length]);
				const [aPrime, bPrime] = identity.transform(edit);
				Assert.is(aPrime.apply(edit.apply(base)), bPrime.apply(base));
			},
		),
		{numRuns: 1000},
	);
});

test("transform convergence holds for both argument orderings", () => {
	fc.assert(
		fc.property(arbitraryConcurrentEdits(), ({base, editA, editB}) => {
			// A.transform(B) converges
			const [aPrime, bPrime] = editA.transform(editB);
			Assert.is(
				bPrime.apply(editA.apply(base)),
				aPrime.apply(editB.apply(base)),
			);
			// B.transform(A) also converges (with B getting left priority)
			const [bPrime2, aPrime2] = editB.transform(editA);
			Assert.is(
				aPrime2.apply(editB.apply(base)),
				bPrime2.apply(editA.apply(base)),
			);
		}),
		{numRuns: 2000},
	);
});

test("transform then apply produces valid string", () => {
	fc.assert(
		fc.property(arbitraryConcurrentEdits(), ({base, editA, editB}) => {
			const [_aPrime, bPrime] = editA.transform(editB);
			const result = bPrime.apply(editA.apply(base));
			Assert.type(result, "string");
		}),
		{numRuns: 1000},
	);
});

// --- apply ---

test("apply: identity edit preserves string", () => {
	fc.assert(
		fc.property(fc.string({minLength: 0, maxLength: 50}), (base) => {
			const identity = new Edit([base.length]);
			Assert.is(identity.apply(base), base);
		}),
		{numRuns: 1000},
	);
});

test("apply: edit produces string of expected length", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const result = edit.apply(base);
				const expectedLen = base.length - edit.deleted.length + edit.inserted.length;
				Assert.is(result.length, expectedLen);
			},
		),
		{numRuns: 2000},
	);
});

test("apply: retained characters are preserved from base", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const result = edit.apply(base);
				// Walk operations: retained spans must appear verbatim in output
				let srcPos = 0;
				let outPos = 0;
				for (const op of edit.operations()) {
					switch (op.type) {
						case "retain": {
							const len = op.end - op.start;
							Assert.is(
								result.slice(outPos, outPos + len),
								base.slice(srcPos, srcPos + len),
							);
							srcPos += len;
							outPos += len;
							break;
						}
						case "delete":
							srcPos += op.end - op.start;
							break;
						case "insert":
							outPos += op.value.length;
							break;
					}
				}
			},
		),
		{numRuns: 2000},
	);
});

test("apply: inserted text appears verbatim in output", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const result = edit.apply(base);
				let outPos = 0;
				for (const op of edit.operations()) {
					switch (op.type) {
						case "retain":
							outPos += op.end - op.start;
							break;
						case "delete":
							break;
						case "insert":
							Assert.is(
								result.slice(outPos, outPos + op.value.length),
								op.value,
							);
							outPos += op.value.length;
							break;
					}
				}
			},
		),
		{numRuns: 2000},
	);
});

test("apply: deleted text matches base at the given positions", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				for (const op of edit.operations()) {
					if (op.type === "delete") {
						Assert.is(
							base.slice(op.start, op.end),
							op.value,
						);
					}
				}
			},
		),
		{numRuns: 2000},
	);
});

test("apply: pure insert edit prepends/appends without losing base", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}),
			fc.string({minLength: 1, maxLength: 10}),
			fc.boolean(),
			(base, text, atEnd) => {
				const builder = Edit.builder(base);
				if (atEnd) {
					builder.retain(base.length).insert(text);
				} else {
					builder.insert(text).retain(base.length);
				}
				const result = builder.build().apply(base);
				Assert.is(result, atEnd ? base + text : text + base);
			},
		),
		{numRuns: 1000},
	);
});

// --- invert ---

test("invert: edit.invert().apply(edit.apply(s)) === s", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const inverted = edit.invert();
				Assert.is(inverted.apply(edit.apply(base)), base);
			},
		),
		{numRuns: 2000},
	);
});

test("invert: double invert is identity", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const result = edit.invert().invert().apply(base);
				Assert.is(result, edit.apply(base));
			},
		),
		{numRuns: 2000},
	);
});

test("invert: swaps inserted and deleted", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const inverted = edit.invert();
				Assert.is(inverted.inserted, edit.deleted);
				Assert.is(inverted.deleted, edit.inserted);
			},
		),
		{numRuns: 1000},
	);
});

// --- compose ---

test("compose: sequential apply equals composed apply", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).chain((edit1) => {
					const mid = edit1.apply(base);
					return arbitraryEdit(mid).map((edit2) => ({base, edit1, edit2}));
				}),
			),
			({base, edit1, edit2}) => {
				const composed = edit1.compose(edit2);
				Assert.is(composed.apply(base), edit2.apply(edit1.apply(base)));
			},
		),
		{numRuns: 2000},
	);
});

test("compose: composing with identity is no-op", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const mid = edit.apply(base);
				const identity = new Edit([mid.length]);
				const composed = edit.compose(identity);
				Assert.is(composed.apply(base), edit.apply(base));
			},
		),
		{numRuns: 1000},
	);
});

test("compose: identity composed with edit equals edit", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const identity = new Edit([base.length]);
				const composed = identity.compose(edit);
				Assert.is(composed.apply(base), edit.apply(base));
			},
		),
		{numRuns: 1000},
	);
});

test("compose: associativity", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 15}).chain((base) =>
				arbitraryEdit(base).chain((edit1) => {
					const s1 = edit1.apply(base);
					return arbitraryEdit(s1).chain((edit2) => {
						const s2 = edit2.apply(s1);
						return arbitraryEdit(s2).map((edit3) => ({base, edit1, edit2, edit3}));
					});
				}),
			),
			({base, edit1, edit2, edit3}) => {
				const leftAssoc = edit1.compose(edit2).compose(edit3);
				const rightAssoc = edit1.compose(edit2.compose(edit3));
				Assert.is(leftAssoc.apply(base), rightAssoc.apply(base));
			},
		),
		{numRuns: 2000},
	);
});

// --- compose + invert ---

test("compose with invert: edit.compose(edit.invert()) is identity", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const composed = edit.compose(edit.invert());
				Assert.is(composed.apply(base), base);
			},
		),
		{numRuns: 2000},
	);
});

// --- diff ---

test("diff: diff(a, b).apply(a) === b", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}),
			fc.string({minLength: 0, maxLength: 20}),
			(a, b) => {
				const edit = Edit.diff(a, b);
				Assert.is(edit.apply(a), b);
			},
		),
		{numRuns: 2000},
	);
});

test("diff: diff(a, a) is identity", () => {
	fc.assert(
		fc.property(fc.string({minLength: 0, maxLength: 20}), (a) => {
			const edit = Edit.diff(a, a);
			Assert.is(edit.apply(a), a);
			Assert.is(edit.inserted, "");
			Assert.is(edit.deleted, "");
		}),
		{numRuns: 1000},
	);
});

// --- normalize ---

test("normalize: normalized edit produces same result", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				Assert.is(edit.normalize().apply(base), edit.apply(base));
			},
		),
		{numRuns: 2000},
	);
});

test("normalize: double normalize is idempotent", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const once = edit.normalize();
				const twice = once.normalize();
				Assert.equal(once.parts, twice.parts);
			},
		),
		{numRuns: 1000},
	);
});

test("normalize: no adjacent same-type operations in parts", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const norm = edit.normalize();
				const parts = norm.parts;
				// Every triplet should have a non-empty deletion or insertion
				for (let i = 0; i < parts.length - 1; i += 3) {
					const deleted = parts[i + 1] as string;
					const inserted = parts[i + 2] as string;
					Assert.ok(
						deleted !== "" || inserted !== "",
						`empty operation at position ${parts[i]}`,
					);
				}
				// Positions must be strictly increasing (no adjacent ops at same position)
				for (let i = 3; i < parts.length - 1; i += 3) {
					const prevEnd = (parts[i - 3] as number) + (parts[i - 2] as string).length;
					const pos = parts[i] as number;
					Assert.ok(prevEnd < pos, `adjacent operations not merged: ${prevEnd} >= ${pos}`);
				}
			},
		),
		{numRuns: 2000},
	);
});

test("normalize: no shared prefix/suffix between deleted and inserted", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const norm = edit.normalize();
				for (let i = 0; i < norm.parts.length - 1; i += 3) {
					const deleted = norm.parts[i + 1] as string;
					const inserted = norm.parts[i + 2] as string;
					if (deleted && inserted) {
						Assert.is(deleted[0] !== inserted[0], true,
							`shared prefix '${deleted[0]}' at position ${norm.parts[i]}`);
						Assert.is(deleted[deleted.length - 1] !== inserted[inserted.length - 1], true,
							`shared suffix '${deleted[deleted.length - 1]}' at position ${norm.parts[i]}`);
					}
				}
			},
		),
		{numRuns: 2000},
	);
});

test("normalize: preserves inserted and deleted content", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const norm = edit.normalize();
				// The actual text transformation must be identical
				Assert.is(norm.apply(base), edit.apply(base));
				// Inversion must also still work
				Assert.is(norm.invert().apply(norm.apply(base)), base);
			},
		),
		{numRuns: 2000},
	);
});

test("normalize + diff: diff always produces normalized output", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}),
			fc.string({minLength: 0, maxLength: 20}),
			(a, b) => {
				const edit = Edit.diff(a, b);
				const norm = edit.normalize();
				Assert.equal(edit.parts, norm.parts);
			},
		),
		{numRuns: 2000},
	);
});

// --- operations / builder roundtrip ---

test("factor and synthesize: synthesizing what factor gives back is the same edit", () => {
	fc.assert(
		fc.property(
			fc.string({maxLength: 20}).chain((base) => arbitraryEdit(base)),
			(edit) => {
				Assert.equal(synthesize(...factor(edit)).parts, edit.parts);
				const normalized = edit.normalize();
				Assert.equal(synthesize(...factor(normalized)).parts, normalized.parts);
			},
		),
	);
});

test("operations: rebuild from operations matches apply", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const builder = Edit.builder(base);
				for (const op of edit.operations()) {
					switch (op.type) {
						case "retain":
							builder.retain(op.end - op.start);
							break;
						case "delete":
							builder.delete(op.end - op.start);
							break;
						case "insert":
							builder.insert(op.value);
							break;
					}
				}
				Assert.is(builder.build().apply(base), edit.apply(base));
			},
		),
		{numRuns: 2000},
	);
});

// --- diff cross-method ---

test("diff + invert: diff(a, b).invert().apply(b) === a", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}),
			fc.string({minLength: 0, maxLength: 20}),
			(a, b) => {
				Assert.is(Edit.diff(a, b).invert().apply(b), a);
			},
		),
		{numRuns: 2000},
	);
});

test("diff + compose: diff(a, b).compose(diff(b, c)).apply(a) === c", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 15}),
			fc.string({minLength: 0, maxLength: 15}),
			fc.string({minLength: 0, maxLength: 15}),
			(a, b, c) => {
				Assert.is(Edit.diff(a, b).compose(Edit.diff(b, c)).apply(a), c);
			},
		),
		{numRuns: 2000},
	);
});

// --- invert cross-method ---

test("invert + compose: edit.invert().compose(edit.invert().invert()) is identity", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const mid = edit.apply(base);
				const inv = edit.invert();
				const composed = inv.compose(inv.invert());
				Assert.is(composed.apply(mid), mid);
			},
		),
		{numRuns: 2000},
	);
});

// --- transform cross-method ---

test("transform + invert: A'.invert() undoes A' on B's output", () => {
	fc.assert(
		fc.property(arbitraryConcurrentEdits(), ({base, editA, editB}) => {
			const [_aPrime, bPrime] = editA.transform(editB);
			const afterA = editA.apply(base);
			const converged = bPrime.apply(afterA);
			Assert.is(bPrime.invert().apply(converged), afterA);
		}),
		{numRuns: 2000},
	);
});

test("transform + compose + invert: round-trip through transform", () => {
	fc.assert(
		fc.property(arbitraryConcurrentEdits(), ({base, editA, editB}) => {
			const [_aPrime, bPrime] = editA.transform(editB);
			// Going forward via A then B' and back via B'.invert() lands on A's output
			const pathAB = editA.compose(bPrime);
			const roundTrip = pathAB.compose(bPrime.invert());
			Assert.is(roundTrip.apply(base), editA.apply(base));
		}),
		{numRuns: 2000},
	);
});

// --- normalize cross-method ---

test("normalize + compose: normalizing inputs doesn't change compose result", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).chain((edit1) => {
					const mid = edit1.apply(base);
					return arbitraryEdit(mid).map((edit2) => ({base, edit1, edit2}));
				}),
			),
			({base, edit1, edit2}) => {
				const raw = edit1.compose(edit2);
				const normalized = edit1.normalize().compose(edit2.normalize());
				Assert.is(raw.apply(base), normalized.apply(base));
			},
		),
		{numRuns: 2000},
	);
});

test("normalize + invert: normalizing before invert doesn't change result", () => {
	fc.assert(
		fc.property(
			fc.string({minLength: 0, maxLength: 20}).chain((base) =>
				arbitraryEdit(base).map((edit) => ({base, edit})),
			),
			({base, edit}) => {
				const raw = edit.invert().apply(edit.apply(base));
				const normalized = edit.normalize().invert().apply(edit.normalize().apply(base));
				Assert.is(raw, base);
				Assert.is(normalized, base);
			},
		),
		{numRuns: 2000},
	);
});

test("transform: no inserted text is dropped", () => {
  // Inserted text uses letters the base never contains, so that normalize()
  // has nothing in common with the deleted text to trim.
  const insert = fc
    .array(fc.constantFrom("x", "y"), { minLength: 1, maxLength: 3 })
    .map((chars) => chars.join(""));
  const edit = (base: string) =>
    fc
      .array(
        fc.oneof(
          fc.record({
            type: fc.constant("retain" as const),
            n: fc.integer({ min: 1, max: 3 }),
          }),
          fc.record({
            type: fc.constant("delete" as const),
            n: fc.integer({ min: 1, max: 3 }),
          }),
          fc.record({ type: fc.constant("insert" as const), value: insert }),
        ),
        { maxLength: 6 },
      )
      .map((ops) => {
        const builder = Edit.builder(base);
        let remaining = base.length;
        for (const op of ops) {
          if (op.type === "insert") {
            builder.insert(op.value);
          } else {
            const n = Math.min(op.n, remaining);
            if (n) {
              if (op.type === "retain") builder.retain(n);
              else builder.delete(n);
              remaining -= n;
            }
          }
        }
        return builder.build();
      });
  const insertedText = (e: Edit) =>
    e
      .operations()
      .map((op) => (op.type === "insert" ? op.value : ""))
      .join("");
  const pair = fc
    .array(fc.constantFrom("a", "b"), { maxLength: 8 })
    .map((chars) => chars.join(""))
    .chain((base) => fc.tuple(fc.constant(base), edit(base), edit(base)));
  fc.assert(
    fc.property(pair, ([base, a, b]) => {
      const [a1, b1] = a.transform(b);
      Assert.is(insertedText(a1), insertedText(a));
      Assert.is(insertedText(b1), insertedText(b));
      Assert.is(a1.apply(b.apply(base)), b1.apply(a.apply(base)));
    }),
    { numRuns: 2000 },
  );
});

// --- Surrogate pairs ---
//
// These emoji share their first half (\ud83d), and some share their second
// half with 🨀 and 🨁 (\ud83e), so that trimming a common prefix or suffix
// one code unit at a time would cut pairs in half.

const emoji = fc.constantFrom("😀", "😁", "😂", "🨀", "🨁", "a");
const emojiText = fc.array(emoji, {maxLength: 6}).map((chars) => chars.join(""));

function isWellFormed(text: string): boolean {
	return !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
		text,
	);
}

/** Whether every boundary of the edit falls between whole characters of `base`. */
function isAligned(edit: Edit, base: string): boolean {
	for (const op of edit.operations()) {
		if (op.type === "insert") {
			if (!isWellFormed(op.value)) {
				return false;
			}
		} else if (!isWellFormed(base.slice(op.start, op.end))) {
			return false;
		}
	}

	return true;
}

test("surrogates: diff never splits a pair", () => {
	fc.assert(
		fc.property(emojiText, emojiText, fc.nat(12), (a, b, hint) => {
			Assert.ok(isAligned(Edit.diff(a, b), a));
			Assert.ok(isAligned(Edit.diff(a, b, hint), a));
			Assert.is(Edit.diff(a, b, hint).apply(a), b);
		}),
		{numRuns: 2000},
	);
});

test("surrogates: normalize never splits a pair", () => {
	fc.assert(
		fc.property(emojiText, emojiText, emojiText, emojiText, (a, b, c, d) => {
			// Replace b with c in the middle of a document.
			const base = a + b + d;
			const edit = Edit.builder(base)
				.retain(a.length)
				.insert(c)
				.delete(b.length)
				.retain(d.length)
				.build();
			const normalized = edit.normalize();
			Assert.ok(isAligned(normalized, base));
			Assert.is(normalized.apply(base), a + c + d);
		}),
		{numRuns: 2000},
	);
});

test("surrogates: concurrent edits from diff converge on well-formed text", () => {
	fc.assert(
		fc.property(emojiText, emojiText, emojiText, emojiText, (base, a, b, c) => {
			const editA = Edit.diff(base, a);
			const editB = Edit.diff(base, b);
			const [a1, b1] = editA.transform(editB);
			Assert.ok(isAligned(a1, b));
			Assert.ok(isAligned(b1, a));
			const merged = a1.apply(b);
			Assert.is(merged, b1.apply(a));
			Assert.ok(isWellFormed(merged), JSON.stringify(merged));
			// A later edit composed onto one side stays aligned too.
			Assert.ok(isAligned(editA.compose(Edit.diff(a, c)), base));
		}),
		{numRuns: 2000},
	);
});

test.run();
