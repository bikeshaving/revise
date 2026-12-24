import type { Edit } from "../edit.js";
import type { Subseq } from "./subseq.js";
/**
 * The same text, sharing nothing with any other string. Engines make a slice
 * of a string point into it, which keeps the whole of it alive: an edit made
 * of slices of a document would hold on to the document. Some engines copy
 * short slices, and some do not.
 */
export declare function detach(text: string): string;
/** The parts of the edit which `factor` takes apart into these. */
export declare function synthesize(insertSeq: Subseq, inserted: string, deleteSeq: Subseq, deleted: string): Array<string | number>;
/**
 * An edit as what it inserts and what it deletes, each a subseq and its text.
 */
export declare function factor(edit: Edit): [Subseq, string, Subseq, string];
/**
 * Given two subseqs and strings which are represented by the included segments
 * of the subseqs, this function combines the two strings so that they overlap
 * according to the positions of the included segments of subseqs.
 *
 * The subseqs must have the same length, and the included segments of these
 * subseqs may not overlap.
 */
export declare function consolidate(subseq1: Subseq, text1: string, subseq2: Subseq, text2: string): string;
/**
 * Given two subseqs as well a string which is represented by the included
 * segments of the first subseq, this function returns the result of removing
 * the included segments of the second subseq from the first subseq.
 *
 * The subseqs must have the same length, and the included segments of the second
 * subseq must overlap with the first subseq’s included segments.
 */
export declare function erase(subseq1: Subseq, str: string, subseq2: Subseq): string;
