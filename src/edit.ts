import {matchText} from "./internal/diff.js";
import {
	consolidate,
	detach,
	erase,
	factor,
	synthesize,
} from "./internal/parts.js";
import * as S from "./internal/subseq.js";

export * as Subseq from "./internal/subseq.js";

// For now, keep the flexible type but add helper functions for type-safe access
type EditParts = Array<string | number>;

export interface InsertOperation {
	type: "insert";
	start: number;
	value: string;
}

export interface RetainOperation {
	type: "retain";
	start: number;
	end: number;
}

export interface DeleteOperation {
	type: "delete";
	start: number;
	end: number;
	value: string;
}

export type Operation = RetainOperation | DeleteOperation | InsertOperation;

export interface EditBuilder {
	insert(value: string): EditBuilder;

	retain(length: number): EditBuilder;

	delete(length: number): EditBuilder;

	concat(edit: Edit): EditBuilder;

	build(): Edit;
}

/** A compact data structure for representing changes to strings. */
export class Edit {
	/**
	 * An array of strings and numbers in string pairs format.
	 *
	 * Format: [position, deleted_string, inserted_string, position, deleted_string, inserted_string, ..., final_position]
	 *
	 * Each triplet represents operations at a specific position:
	 * - position: where in the original text this operation occurs
	 * - deleted_string: text to delete (empty string if no deletion)
	 * - inserted_string: text to insert (empty string if no insertion)
	 * - final_position: the length of the original text
	 *
	 * Retains are implicit between positions.
	 *
	 * Examples:
	 *
	 *   [1, "ello", "i", 11]
	 *   Retain from 0 to 1
	 *   At position 1: delete "ello", insert "i"
	 *   Retain from 5 (1 + len("ello")) to 11
	 *
	 *   [5, "", "oo", 11]
	 *   Retain from 0 to 5
	 *   At position 5: insert "oo"
	 *   Retain from 5 to 11
	 */
	declare parts: EditParts;

	constructor(parts: Array<string | number>) {
		validateEditParts(parts);
		this.parts = parts;
	}

	/** A string which represents a concatenation of all insertions. */
	get inserted(): string {
		let text = "";
		for (let i = 2; i < this.parts.length; i += 3) {
			const inserted = this.parts[i] as string;
			text += inserted;
		}
		return text;
	}

	/** A string which represents a concatenation of all deletions. */
	get deleted(): string {
		let text = "";
		for (let i = 1; i < this.parts.length; i += 3) {
			const deleted = this.parts[i] as string;
			text += deleted;
		}
		return text;
	}

	static builder(value = ""): EditBuilder {
		let index = 0;
		let inserted = "";
		let deleted = "";
		const insertSeq: S.Subseq = [];
		const deleteSeq: S.Subseq = [];

		return {
			retain(length: number) {
				if (value != null && value !== "") {
					length = Math.min(value.length - index, length);
				}

				if (length > 0) {
					index += length;
					S.pushSegment(insertSeq, length, false);
					S.pushSegment(deleteSeq, length, false);
				}
				return this;
			},

			delete(length: number) {
				if (value != null && value !== "") {
					length = Math.min(value.length - index, length);
					deleted += value.slice(index, index + length);
				}
				// When no text is provided, deletion is tracked as empty string

				index += length;
				S.pushSegment(insertSeq, length, false);
				S.pushSegment(deleteSeq, length, true);
				return this;
			},

			insert(value: string) {
				S.pushSegment(insertSeq, value.length, true);
				inserted += value;
				return this;
			},

			concat(edit: Edit) {
				const ops = edit.operations();
				for (const op of ops) {
					switch (op.type) {
						case "delete":
							this.delete(op.end - op.start);
							break;
						case "insert":
							this.insert(op.value);
							break;
						case "retain":
							this.retain(op.end - op.start);
							break;
					}
				}

				if (value != null && index > value.length) {
					throw new RangeError("Edit is longer than original value");
				}

				return this;
			},

			build(): Edit {
				if (value != null && index < value.length) {
					S.pushSegment(insertSeq, value.length - index, false);
					S.pushSegment(deleteSeq, value.length - index, false);
				}

				return new Edit(
					synthesize(insertSeq, detach(inserted), deleteSeq, detach(deleted)),
				);
			},
		};
	}

	/**
	 * Given two strings, this method finds an edit which can be applied to the
	 * first string to result in the second.
	 *
	 * Without a hint, it is the smallest edit by lines and then by words, so
	 * that text which stayed the same between two changes is left alone.
	 *
	 * @param startHint - Where the change was made, for one change in one place,
	 * such as typing or pasting. The edit then replaces a single range, even if
	 * some of the new text is the same as what it replaced. The hint also
	 * disambiguates edits which cannot be inferred by comparing the text alone.
	 * For example, inserting "a" into the string "aaaa" to make it "aaaaa" could
	 * be an insertion at any index in the string. This value should be the
	 * smaller of the start indices of the selection from before and after the
	 * edit.
	 */
	static diff(text1: string, text2: string, startHint?: number): Edit {
		const [prefix, suffix] = commonLengths(text1, text2, startHint);
		const end1 = text1.length - suffix;
		const end2 = text2.length - suffix;
		const single = Edit.builder(text1)
			.retain(prefix)
			.insert(text2.slice(prefix, end2))
			.delete(end1 - prefix)
			.retain(suffix)
			.build();
		if (startHint !== undefined || prefix === end1 || prefix === end2) {
			return single;
		}

		// Only the lines which hold the changes need comparing.
		const start = prefix && text1.lastIndexOf("\n", prefix - 1) + 1;
		const newline = text1.indexOf("\n", end1);
		const rest = newline === -1 ? 0 : text1.length - newline - 1;
		const lines1 = text1.slice(start, text1.length - rest);
		const lines2 = text2.slice(start, text2.length - rest);
		const builder = Edit.builder(text1).retain(start);
		let changed = 0;
		let index1 = 0;
		let index2 = 0;
		for (const [start1, start2, length] of [
			...matchText(lines1, lines2),
			[lines1.length, lines2.length, 0],
		]) {
			// A word can have changed in part.
			const deleted = lines1.slice(index1, start1);
			const inserted = lines2.slice(index2, start2);
			const [prefix, suffix] = commonLengths(deleted, inserted);
			builder
				.retain(prefix)
				.insert(inserted.slice(prefix, inserted.length - suffix))
				.delete(deleted.length - prefix - suffix)
				.retain(suffix + length);
			changed += deleted.length + inserted.length - 2 * (prefix + suffix);
			index1 = start1 + length;
			index2 = start2 + length;
		}

		// Matching the most words can keep fewer characters than one replacement.
		return changed < end1 + end2 - 2 * prefix
			? builder.retain(rest).build()
			: single;
	}

	/**
	 * Returns an array of operations, which is more readable than the parts
	 * array.
	 *
	 *   new Edit([0, "old", "new", 3, "", "", 6]).operations();
	 *   [
	 *     {type: "delete", start: 0, end: 3, value: "old"},
	 *     {type: "insert", start: 0, value: "new"},
	 *     {type: "retain", start: 3, end: 6},
	 *   ]
	 *
	 * When insertions and deletions happen at the same index, deletions will
	 * always appear before insertions in the operations array (deletion-first format).
	 */
	operations(): Operation[] {
		const operations: Operation[] = [];
		let currentPos = 0;

		// Handle empty edit (just final position)
		if (this.parts.length === 1) {
			const finalPos = this.parts[0] as number;
			if (finalPos > 0) {
				operations.push({type: "retain", start: 0, end: finalPos});
			}
			return operations;
		}

		// Process triplets
		for (let i = 0; i < this.parts.length - 1; i += 3) {
			const position = this.parts[i] as number;
			const deleted = this.parts[i + 1] as string;
			const inserted = this.parts[i + 2] as string;

			// Add retain operation for gap if needed
			if (position > currentPos) {
				operations.push({type: "retain", start: currentPos, end: position});
			}

			// Add operations at this position (deletion-first format)
			if (deleted) {
				operations.push({
					type: "delete",
					start: position,
					end: position + deleted.length,
					value: deleted,
				});
			}
			if (inserted) {
				operations.push({type: "insert", start: position, value: inserted});
			}

			// Move current position past the deletion
			currentPos = position + deleted.length;
		}

		// Handle final retain if needed
		const finalPos = this.parts[this.parts.length - 1] as number;
		if (finalPos > currentPos) {
			operations.push({type: "retain", start: currentPos, end: finalPos});
		}

		return operations;
	}

	apply(text: string): string {
		let result = "";
		let sourcePos = 0;
		const operations = this.operations();

		for (let i = 0; i < operations.length; i++) {
			const op = operations[i];
			switch (op.type) {
				case "retain":
					result += text.slice(sourcePos, sourcePos + (op.end - op.start));
					sourcePos += op.end - op.start;
					break;
				case "delete":
					sourcePos += op.end - op.start;
					break;
				case "insert":
					result += op.value;
					break;
			}
		}

		return result;
	}

	/** Composes two consecutive edits. */
	compose(that: Edit): Edit {
		const factoredA = factor(this);
		const factoredB = factor(that);
		let [insertSeqA, insertedA, deleteSeqA] = factoredA;
		let [insertSeqB, , deleteSeqB, deletedB] = factoredB;
		const deletedA = factoredA[3];
		const insertedB = factoredB[1];
		// Expand all subseqs so that they share the same coordinate space.
		deleteSeqA = S.expand(deleteSeqA, insertSeqA);
		deleteSeqB = S.expand(deleteSeqB, deleteSeqA);
		[deleteSeqA, insertSeqB] = S.interleave(deleteSeqA, insertSeqB);
		deleteSeqB = S.expand(deleteSeqB, insertSeqB);
		insertSeqA = S.expand(insertSeqA, insertSeqB);

		{
			// Find insertions which have been deleted and remove them.
			const toggleSeq = S.intersection(insertSeqA, deleteSeqB);
			if (S.measure(toggleSeq).includedLength) {
				deleteSeqA = S.shrink(deleteSeqA, toggleSeq);
				insertedA = erase(insertSeqA, insertedA, toggleSeq);
				insertSeqA = S.shrink(insertSeqA, toggleSeq);
				deletedB = erase(deleteSeqB, deletedB, toggleSeq);
				deleteSeqB = S.shrink(deleteSeqB, toggleSeq);
				insertSeqB = S.shrink(insertSeqB, toggleSeq);
			}
		}

		const insertSeq = S.union(insertSeqA, insertSeqB);
		const inserted = consolidate(insertSeqA, insertedA, insertSeqB, insertedB);
		const deleteSeq = S.shrink(S.union(deleteSeqA, deleteSeqB), insertSeq);
		const deleted = consolidate(deleteSeqA, deletedA, deleteSeqB, deletedB);
		return new Edit(
			synthesize(insertSeq, inserted, deleteSeq, deleted),
		).normalize();
	}

	invert(): Edit {
		const [factoredInsertSeq, inserted, factoredDeleteSeq, deleted] =
			factor(this);
		const deleteSeq = S.expand(factoredDeleteSeq, factoredInsertSeq);
		const insertSeq = S.shrink(factoredInsertSeq, deleteSeq);
		return new Edit(synthesize(deleteSeq, deleted, insertSeq, inserted));
	}

	/**
	 * Transforms two concurrent edits against the same base document.
	 *
	 * Given edits A and B both applicable to the same document s0, returns
	 * [A', B'] such that:
	 *   B'.apply(A.apply(s0)) === A'.apply(B.apply(s0))
	 *
	 * A' is A adjusted to apply after B has been applied.
	 * B' is B adjusted to apply after A has been applied.
	 *
	 * When both edits insert at the same position, `this` (A) gets left
	 * priority (its insertion appears first in the converged result).
	 *
	 * Insertions are never dropped: text inserted inside a range which the
	 * other edit deletes survives, and the deletion is split around it.
	 *
	 * This is correct for two parties, such as a client and a server which
	 * orders every edit. It is not enough for three or more peers which
	 * exchange edits directly; use EditableState for that.
	 */
	transform(that: Edit): [Edit, Edit] {
		const [insertSeqL, insertedL, deleteSeqL, deletedL] = factor(this);
		const [insertSeqR, insertedR, deleteSeqR, deletedR] = factor(that);

		// Interleave to establish a combined coordinate space and resolve insertion ordering.
		const [insertSeqL2, insertSeqR2] = S.interleave(insertSeqL, insertSeqR);

		// Lift deleteSeqs from base into the combined space.
		const insertSeqUnion = S.union(insertSeqL2, insertSeqR2);
		const deleteSeqL1 = S.expand(deleteSeqL, insertSeqUnion);
		const deleteSeqR1 = S.expand(deleteSeqR, insertSeqUnion);

		// Each side only deletes what the other hasn't already deleted.
		const deleteOnlyL = S.difference(deleteSeqL1, deleteSeqR1);
		const deleteOnlyR = S.difference(deleteSeqR1, deleteSeqL1);

		// Build deleted strings by erasing overlap in base coordinates.
		const deleteOverlap = S.intersection(deleteSeqL, deleteSeqR);
		const deletedL1 = erase(deleteSeqL, deletedL, deleteOverlap);
		const deletedR1 = erase(deleteSeqR, deletedR, deleteOverlap);

		// Build resultL (operates on R's output).
		const insertSeqL3 = S.shrink(insertSeqL2, deleteSeqR1);
		const deleteOnlyL1 = S.shrink(deleteOnlyL, deleteSeqR1);
		const deleteSeqL2 = S.shrink(deleteOnlyL1, insertSeqL3);

		// Build resultR (operates on L's output).
		const insertSeqR3 = S.shrink(insertSeqR2, deleteSeqL1);
		const deleteOnlyR1 = S.shrink(deleteOnlyR, deleteSeqL1);
		const deleteSeqR2 = S.shrink(deleteOnlyR1, insertSeqR3);

		const resultL = new Edit(
			synthesize(insertSeqL3, insertedL, deleteSeqL2, deletedL1),
		).normalize();
		const resultR = new Edit(
			synthesize(insertSeqR3, insertedR, deleteSeqR2, deletedR1),
		).normalize();
		return [resultL, resultR];
	}

	normalize(): Edit {
		const insertSeq: number[] = [];
		const deleteSeq: number[] = [];
		let inserted = "";
		let deleted = "";
		let insertion: string | undefined;
		const operations = this.operations();

		for (let i = 0; i < operations.length; i++) {
			const op = operations[i];
			switch (op.type) {
				case "insert": {
					insertion = op.value;
					break;
				}

				case "retain": {
					if (insertion !== undefined) {
						S.pushSegment(insertSeq, insertion.length, true);
						inserted += insertion;
						insertion = undefined;
					}

					S.pushSegment(insertSeq, op.end - op.start, false);
					S.pushSegment(deleteSeq, op.end - op.start, false);
					break;
				}

				case "delete": {
					const length = op.end - op.start;
					const deletion = op.value;
					let prefix = 0;
					let suffix = 0;
					if (insertion !== undefined) {
						if (insertion === deletion) {
							prefix = deletion.length;
						} else {
							prefix = commonPrefixLength(insertion, deletion);
							const insertionRemainder = insertion.slice(prefix);
							const deletionRemainder = deletion.slice(prefix);
							suffix = commonSuffixLength(
								insertionRemainder,
								deletionRemainder,
							);
						}

						S.pushSegment(insertSeq, prefix, false);
						S.pushSegment(insertSeq, insertion.length - prefix - suffix, true);
						inserted += insertion.slice(prefix, insertion.length - suffix);
					}

					deleted += deletion.slice(prefix, deletion.length - suffix);
					S.pushSegment(deleteSeq, prefix, false);
					S.pushSegment(deleteSeq, length - prefix - suffix, true);
					S.pushSegment(deleteSeq, suffix, false);

					S.pushSegment(insertSeq, length - prefix - suffix, false);
					S.pushSegment(insertSeq, suffix, false);
					insertion = undefined;
					break;
				}
			}
		}

		if (insertion !== undefined) {
			S.pushSegment(insertSeq, insertion.length, true);
			inserted += insertion;
		}

		const result = new Edit(
			synthesize(insertSeq, inserted, deleteSeq, deleted),
		);

		if (result.parts.length <= 1) {
			return result;
		}

		// Apply edit-level compaction for adjacent operations
		const compactedParts: Array<string | number> = [];

		for (let i = 0; i < result.parts.length - 1; i += 3) {
			const position = result.parts[i] as number;
			const deleted = result.parts[i + 1] as string;
			const inserted = result.parts[i + 2] as string;

			// Apply prefix/suffix optimization between deleted and inserted
			if (deleted && inserted) {
				const prefixLen = commonPrefixLength(deleted, inserted);

				const deletedRemainder = deleted.slice(prefixLen);
				const insertedRemainder = inserted.slice(prefixLen);
				const suffixLen = commonSuffixLength(
					deletedRemainder,
					insertedRemainder,
				);

				// Only include the differing parts
				if (prefixLen > 0 || suffixLen > 0) {
					const optimizedDeleted = deleted.slice(
						prefixLen,
						deleted.length - suffixLen,
					);
					const optimizedInserted = inserted.slice(
						prefixLen,
						inserted.length - suffixLen,
					);
					const optimizedPosition = position + prefixLen;

					// Only add if there's actually a change
					if (optimizedDeleted || optimizedInserted) {
						compactedParts.push(
							optimizedPosition,
							optimizedDeleted,
							optimizedInserted,
						);
					}
				} else {
					// No optimization possible, keep as-is
					compactedParts.push(position, deleted, inserted);
				}
			} else {
				// No optimization needed for operations with only delete or only insert
				compactedParts.push(position, deleted, inserted);
			}
		}

		// Always add final position
		compactedParts.push(result.parts[result.parts.length - 1]);

		return new Edit(compactedParts);
	}

	hasChangesBetween(start: number, end: number): boolean {
		const ops = this.operations();
		for (const op of ops) {
			switch (op.type) {
				case "delete": {
					if (
						(start <= op.start && op.start <= end) ||
						(start <= op.end && op.end <= end)
					) {
						return true;
					}

					break;
				}
				case "insert": {
					if (start <= op.start && op.start <= end) {
						return true;
					}

					break;
				}
			}
		}

		return false;
	}
}

/** @returns The length of the common prefix between two strings. */
function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
	return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * How much two strings have in common at the start and at the end, without
 * the two overlapping.
 */
function commonLengths(
	text1: string,
	text2: string,
	startHint?: number,
): [prefix: number, suffix: number] {
	let prefix = commonPrefixLength(text1, text2);
	let suffix = commonSuffixLength(text1, text2);

	// prefix and suffix overlap when edits are in runs of the same character.
	if (prefix + suffix > Math.min(text1.length, text2.length)) {
		if (startHint != null && startHint >= 0) {
			prefix = Math.min(prefix, startHint);
			if (prefix > 0 && isHighSurrogate(text1.charCodeAt(prefix - 1))) {
				prefix--;
			}
		}

		// Recalculate suffix for the sliced strings
		suffix = commonSuffixLength(text1.slice(prefix), text2.slice(prefix));
	}

	return [prefix, suffix];
}

/**
 * The length of the longest common prefix which does not end in the middle
 * of a surrogate pair.
 */
function commonPrefixLength(text1: string, text2: string): number {
	let min = 0;
	let max = Math.min(text1.length, text2.length);
	let mid = max;
	while (min < mid) {
		if (text1.slice(min, mid) === text2.slice(min, mid)) {
			min = mid;
		} else {
			max = mid;
		}
		mid = Math.floor((max - min) / 2 + min);
	}

	// Do not end the prefix between the two halves of a surrogate pair.
	if (mid > 0 && isHighSurrogate(text1.charCodeAt(mid - 1))) {
		mid--;
	}

	return mid;
}

/** @returns The length of the common suffix between two strings. */

/**
 * The length of the longest common suffix which does not start in the middle
 * of a surrogate pair.
 */
function commonSuffixLength(text1: string, text2: string): number {
	let min = 0;
	let max = Math.min(text1.length, text2.length);
	let mid = max;
	while (min < mid) {
		if (
			text1.slice(text1.length - mid, text1.length - min) ===
			text2.slice(text2.length - mid, text2.length - min)
		) {
			min = mid;
		} else {
			max = mid;
		}
		mid = Math.floor((max - min) / 2 + min);
	}

	// Do not start the suffix between the two halves of a surrogate pair.
	if (mid > 0 && isLowSurrogate(text1.charCodeAt(text1.length - mid))) {
		mid--;
	}

	return mid;
}

function validateEditParts(parts: Array<string | number>): void {
	// Check minimum length (must be at least final position)
	if (parts.length === 0) {
		throw new Error("Edit parts cannot be empty");
	}

	// Check length follows triplet pattern: operations * 3 + final position
	if (parts.length !== 1 && (parts.length - 1) % 3 !== 0) {
		throw new Error(
			`Edit parts length ${parts.length} is invalid - must be 1 or (operations * 3 + 1)`,
		);
	}

	// For empty edit (just final position)
	if (parts.length === 1) {
		if (typeof parts[0] !== "number") {
			throw new Error("Single-element edit must be a number (final position)");
		}
		if (parts[0] < 0) {
			throw new Error("Final position cannot be negative");
		}
		return;
	}

	// Validate triplet structure and ordering
	const finalPos = parts[parts.length - 1];
	if (typeof finalPos !== "number") {
		throw new Error("Final position must be a number");
	}
	if (finalPos < 0) {
		throw new Error("Final position cannot be negative");
	}

	let previousPos = -1;
	for (let i = 0; i < parts.length - 1; i += 3) {
		const position = parts[i];
		const deleted = parts[i + 1];
		const inserted = parts[i + 2];

		// Validate types
		if (typeof position !== "number") {
			throw new Error(
				`Position at index ${i} must be a number, got ${typeof position}`,
			);
		}
		if (typeof deleted !== "string") {
			throw new Error(
				`Deleted at index ${i + 1} must be a string, got ${typeof deleted}`,
			);
		}
		if (typeof inserted !== "string") {
			throw new Error(
				`Inserted at index ${i + 2} must be a string, got ${typeof inserted}`,
			);
		}

		// Validate position ordering
		if (position < 0) {
			throw new Error(`Position ${position} at index ${i} cannot be negative`);
		}
		if (position <= previousPos) {
			throw new Error(
				`Position ${position} at index ${i} must be > previous end position ${previousPos}`,
			);
		}

		// Validate deletion doesn't exceed next position or final position
		const deletionEnd = position + deleted.length;
		const nextIndex = i + 3;
		if (nextIndex < parts.length - 1) {
			// There's a next operation
			const nextPos = parts[nextIndex] as number;
			if (deletionEnd > nextPos) {
				throw new Error(
					`Deletion at position ${position} extends to ${deletionEnd}, exceeding next position ${nextPos}`,
				);
			}
		} else {
			// This is the last operation, check against final position
			if (deletionEnd > finalPos) {
				throw new Error(
					`Deletion at position ${position} extends to ${deletionEnd}, exceeding final position ${finalPos}`,
				);
			}
		}

		previousPos = deletionEnd;
	}

	// Validate final position is reachable
	if (previousPos > finalPos) {
		throw new Error(
			`Operations extend to position ${previousPos}, exceeding final position ${finalPos}`,
		);
	}
}
