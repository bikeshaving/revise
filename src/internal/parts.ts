import type {Edit} from "../edit.js";
import * as S from "./subseq.js";
import type {Subseq} from "./subseq.js";

/**
 * The same text, sharing nothing with any other string. Engines make a slice
 * of a string point into it, which keeps the whole of it alive: an edit made
 * of slices of a document would hold on to the document. Some engines copy
 * short slices, and some do not.
 */
export function detach(text: string): string {
	return text.length > 1 ? JSON.parse(JSON.stringify(text)) : text;
}

/** The parts of the edit which `factor` takes apart into these. */
export function synthesize(
	insertSeq: Subseq,
	inserted: string,
	deleteSeq: Subseq,
	deleted: string,
): Array<string | number> {
	if (S.measure(insertSeq).includedLength !== inserted.length) {
		throw new Error("insertSeq and inserted string do not match in length");
	} else if (S.measure(deleteSeq).includedLength !== deleted.length) {
		throw new Error("deleteSeq and deleted string do not match in length");
	}

	const parts: Array<string | number> = [];
	let insertIndex = 0;
	let deleteIndex = 0;
	let position = 0; // Position in original text

	// Track pending operations to merge adjacent ones
	let pendingPos = -1;
	let pendingDeleted = "";
	let pendingInserted = "";

	function flushPending(): void {
		if (pendingPos >= 0 && (pendingDeleted || pendingInserted)) {
			parts.push(pendingPos, pendingDeleted, pendingInserted);
			pendingPos = -1;
			pendingDeleted = "";
			pendingInserted = "";
		}
	}

	// Expand deleteSeq to align with insertSeq
	const expandedDeleteSeq = S.expand(deleteSeq, insertSeq);

	// Align both sequences
	for (const [length, deleting, inserting] of S.align(
		expandedDeleteSeq,
		insertSeq,
	)) {
		if (deleting || inserting) {
			// We have an operation at this position
			const deletedText = deleting
				? deleted.slice(deleteIndex, deleteIndex + length)
				: "";
			const insertedText = inserting
				? inserted.slice(insertIndex, insertIndex + length)
				: "";

			// Check if we can merge with pending operation
			if (pendingPos >= 0 && position === pendingPos + pendingDeleted.length) {
				// Adjacent operation - merge it
				pendingDeleted += deletedText;
				pendingInserted += insertedText;
			} else {
				// New operation position - flush pending and start new
				flushPending();
				pendingPos = position;
				pendingDeleted = deletedText;
				pendingInserted = insertedText;
			}

			if (deleting) {
				deleteIndex += length;
			}
			if (inserting) {
				insertIndex += length;
			}
		}

		// Update position - only advance for non-inserted segments
		if (!inserting || deleting) {
			position += length;
		}
	}

	// Flush any remaining pending operation
	flushPending();

	// Always add final position
	const totalLength = S.measure(deleteSeq).length;
	parts.push(totalLength);

	return parts;
}

/**
 * An edit as what it inserts and what it deletes, each a subseq and its text.
 */
export function factor(edit: Edit): [Subseq, string, Subseq, string] {
	const insertSeq: number[] = [];
	const deleteSeq: number[] = [];
	let inserted = "";
	let deleted = "";
	const operations = edit.operations();

	for (let i = 0; i < operations.length; i++) {
		const op = operations[i];
		switch (op.type) {
			case "retain": {
				const length = op.end - op.start;
				S.pushSegment(insertSeq, length, false);
				S.pushSegment(deleteSeq, length, false);
				break;
			}
			case "delete": {
				const length = op.end - op.start;
				S.pushSegment(insertSeq, length, false);
				S.pushSegment(deleteSeq, length, true);
				deleted += op.value;
				break;
			}
			case "insert":
				S.pushSegment(insertSeq, op.value.length, true);
				inserted += op.value;
				break;
		}
	}

	return [insertSeq, inserted, deleteSeq, deleted];
}

/**
 * Given two subseqs and strings which are represented by the included segments
 * of the subseqs, this function combines the two strings so that they overlap
 * according to the positions of the included segments of subseqs.
 *
 * The subseqs must have the same length, and the included segments of these
 * subseqs may not overlap.
 */
export function consolidate(
	subseq1: Subseq,
	text1: string,
	subseq2: Subseq,
	text2: string,
): string {
	let i1 = 0;
	let i2 = 0;
	let result = "";
	for (const [length, included1, included2] of S.align(subseq1, subseq2)) {
		if (included1 && included2) {
			throw new Error("Overlapping subseqs");
		} else if (included1) {
			result += text1.slice(i1, i1 + length);
			i1 += length;
		} else if (included2) {
			result += text2.slice(i2, i2 + length);
			i2 += length;
		}
	}

	return result;
}

/**
 * Given two subseqs as well a string which is represented by the included
 * segments of the first subseq, this function returns the result of removing
 * the included segments of the second subseq from the first subseq.
 *
 * The subseqs must have the same length, and the included segments of the second
 * subseq must overlap with the first subseq’s included segments.
 */
export function erase(subseq1: Subseq, str: string, subseq2: Subseq): string {
	let i = 0;
	let result = "";
	for (const [length, included1, included2] of S.align(subseq1, subseq2)) {
		if (included1) {
			if (!included2) {
				result += str.slice(i, i + length);
			}

			i += length;
		} else if (included2) {
			throw new Error("Non-overlapping subseqs");
		}
	}

	return result;
}
