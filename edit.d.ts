export * as Subseq from "./internal/subseq.js";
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
export declare class Edit {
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
    parts: EditParts;
    constructor(parts: Array<string | number>);
    /** A string which represents a concatenation of all insertions. */
    get inserted(): string;
    /** A string which represents a concatenation of all deletions. */
    get deleted(): string;
    static builder(value?: string): EditBuilder;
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
    static diff(text1: string, text2: string, startHint?: number): Edit;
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
    operations(): Operation[];
    apply(text: string): string;
    /** Composes two consecutive edits. */
    compose(that: Edit): Edit;
    invert(): Edit;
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
    transform(that: Edit): [Edit, Edit];
    normalize(): Edit;
    hasChangesBetween(start: number, end: number): boolean;
}
