import { Edit } from "../edit.js";
import type { EditId } from "./message.js";
declare const _join: unique symbol;
/**
 * One step of the history: the edits made for it, then the edits which
 * undid and redid it, in turn.
 */
export declare class HistoryGroup {
    /** The first of the step's edits, which names it from then on. */
    id: EditId;
    /**
     * The ids, as runs of `count` from one copy whose clocks go up by one, as
     * those of typing do. An id for each keystroke would take far more memory
     * than the packed log does.
     */
    runs: Array<{
        clock: number;
        site: string;
        count: number;
    }>;
    /** How many of the ids are the step's own edits, before any undo. */
    edits: number;
    /**
     * The change which last did, undid or redid the step: at first its own
     * edits composed, which also decides what joins it. Null if it is not
     * known, as for a step restored without it.
     */
    edit: Edit | null;
    /**
     * A count of the changes from outside the history, such as remote edits,
     * when the step last changed. While it holds, the document is as `edit`
     * left it, once the steps after this one are undone, so the inverse of
     * `edit` is exactly what undoing or redoing the step changes.
     */
    mark: number;
    /**
     * Whether undo or redo passed over the step, which had nothing left to
     * take back, such as text which someone else had since deleted. It is
     * where it was, so the next step the other way moves it back unchanged.
     */
    skipped: boolean;
    constructor(ids: EditId[], { id, edits, edit, mark, skipped }: {
        id?: EditId;
        edits?: number;
        edit: Edit | null;
        mark: number;
        skipped?: boolean;
    });
    /** Every edit made for the step, in order, as ids in the log. */
    get ids(): EditId[];
    add([clock, site]: EditId): void;
    /** The edits to revert to take the step back or forward again. */
    revertible(): EditId[];
    /** Adds another of the step's own edits, after any undo and redo of it. */
    extend(id: EditId): void;
}
/**
 * Takes a step back, or forward again, and returns the id and change of the
 * revert which did it, with the count of changes from outside the history,
 * or null if nothing was left of the step to take back.
 */
export type Revert = (group: HistoryGroup) => {
    id: EditId;
    edit: Edit;
    mark: number;
} | null;
/**
 * Which edits undo and redo take back, as groups of ids in the log of an
 * EditableState. The log holds the edits themselves.
 *
 * Consecutive simple edits, such as typing, go in one group until a
 * checkpoint.
 */
export declare class EditHistory {
    current: HistoryGroup | undefined;
    undoStack: HistoryGroup[];
    redoStack: HistoryGroup[];
    /**
     * The most steps to keep: the oldest are dropped to make room for new
     * ones, and what they did can no longer be undone.
     */
    limit: number;
    constructor(limit?: number);
    checkpoint(): void;
    /**
     * Records a local edit with the id it was given in the log. `mark` counts
     * the changes from outside the history so far. With `join`, the edit goes
     * in the latest group, whatever either of them did.
     */
    append(edit: Edit, id: EditId, mark?: number, join?: boolean): void;
    canUndo(): boolean;
    canRedo(): boolean;
    /**
     * Undoes the latest group which `revert` can take back: its own edits at
     * first, then whichever revert last undid or redid them. A group with
     * nothing left to take back is skipped. Returns the change, or null if
     * there was no such group.
     */
    undo(revert: Revert): Edit | null;
    /** Redoes the latest undone group, like undo(). */
    redo(revert: Revert): Edit | null;
    /** Every group which undo or redo could still revert. */
    groups(): HistoryGroup[];
    /**
     * Adds an edit to the latest group. Returns false if there is none which
     * it can join: right after an undo, the latest is not what came before.
     */
    [_join](edit: Edit, id: EditId, mark: number): boolean;
}
export {};
