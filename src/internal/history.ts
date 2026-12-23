import {Edit} from "../edit.js";
import type {EditId} from "./message.js";

const _join = Symbol.for("EditHistory._join");

/**
 * An edit equal to `edit` whose strings share nothing with any other string.
 * Composing builds each string out of slices of the last, and engines keep
 * what a slice came from alive, so a group's edit would otherwise hold every
 * intermediate string of its typing.
 */
function compact(edit: Edit): Edit {
	return new Edit(JSON.parse(JSON.stringify(edit.parts)));
}

// TODO: Figure out if these make sense as Edit methods.
function isNoop(edit: Edit): boolean {
	const operations = edit.operations();
	return operations.length === 1 && operations[0].type === "retain";
}

function isComplex(edit: Edit): boolean {
	let count = 0;
	for (const op of edit.operations()) {
		if (op.type !== "retain") {
			count++;
			if (count > 1) {
				return true;
			}
		}
	}

	return false;
}

/**
 * One step of the history: the edits made for it, then the edits which
 * undid and redid it, in turn.
 */
export class HistoryGroup {
	/** The first of the step's edits, which names it from then on. */
	id: EditId;

	/**
	 * The ids, as runs of `count` from one copy whose clocks go up by one, as
	 * those of typing do. An id for each keystroke would take far more memory
	 * than the packed log does.
	 */
	runs: Array<{clock: number; site: string; count: number}>;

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

	constructor(
		ids: EditId[],
		{id = ids[0], edits = ids.length, edit, mark, skipped = false}: {
			id?: EditId;
			edits?: number;
			edit: Edit | null;
			mark: number;
			skipped?: boolean;
		},
	) {
		this.id = id;
		this.runs = [];
		this.edits = edits;
		this.edit = edit;
		this.mark = mark;
		this.skipped = skipped;
		for (const id of ids) {
			this.add(id);
		}
	}

	/** Every edit made for the step, in order, as ids in the log. */
	get ids(): EditId[] {
		return this.runs.flatMap(({clock, site, count}) =>
			Array.from({length: count}, (_, i): EditId => [clock + i, site]));
	}

	add([clock, site]: EditId): void {
		const last = this.runs[this.runs.length - 1];
		if (last && last.site === site && last.clock + last.count === clock) {
			last.count++;
		} else {
			this.runs.push({clock, site, count: 1});
		}
	}

	/** The edits to revert to take the step back or forward again. */
	revertible(): EditId[] {
		const {ids} = this;
		return ids.length === this.edits ? ids : ids.slice(-1);
	}

	/** Adds another of the step's own edits, after any undo and redo of it. */
	extend(id: EditId): void {
		if (this.runs.reduce((sum, run) => sum + run.count, 0) > this.edits) {
			// Reverting the redo takes back all there was.
			const {clock, site, count} = this.runs[this.runs.length - 1];
			this.runs = [{clock: clock + count - 1, site, count: 1}];
			this.edits = 1;
		}

		this.add(id);
		this.edits++;
	}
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
export class EditHistory {
	current: HistoryGroup | undefined;
	undoStack: HistoryGroup[];
	redoStack: HistoryGroup[];

	/**
	 * The most steps to keep: the oldest are dropped to make room for new
	 * ones, and what they did can no longer be undone.
	 */
	limit: number;

	constructor(limit = Infinity) {
		this.limit = limit;
		this.current = undefined;
		this.undoStack = [];
		this.redoStack = [];
	}

	checkpoint(): void {
		if (this.current) {
			if (this.current.edit !== null) {
				this.current.edit = compact(this.current.edit);
			}

			this.undoStack.push(this.current);
			this.current = undefined;
		}
	}

	/**
	 * Records a local edit with the id it was given in the log. `mark` counts
	 * the changes from outside the history so far. With `join`, the edit goes
	 * in the latest group, whatever either of them did.
	 */
	append(edit: Edit, id: EditId, mark = 0, join = false): void {
		if (isNoop(edit)) {
			return;
		} else if (join && this[_join](edit, id, mark)) {
			return;
		} else if (this.redoStack.length) {
			this.redoStack.length = 0;
		}

		const current = this.current;
		if (
			current &&
			current.mark === mark &&
			current.edit !== null &&
			!isComplex(current.edit) &&
			!isComplex(edit)
		) {
			current.add(id);
			current.edits++;
			current.edit = current.edit.compose(edit);
			return;
		}

		this.checkpoint();
		const excess = this.undoStack.length + 1 - this.limit;
		if (excess > 0) {
			this.undoStack.splice(0, excess);
		}

		if (this.limit < 1) {
			return;
		}

		this.current = new HistoryGroup([id], {edit, mark});
	}

	canUndo(): boolean {
		return !!(this.current || this.undoStack.length);
	}

	canRedo(): boolean {
		return !!this.redoStack.length;
	}

	/**
	 * Undoes the latest group which `revert` can take back: its own edits at
	 * first, then whichever revert last undid or redid them. A group with
	 * nothing left to take back is skipped. Returns the change, or null if
	 * there was no such group.
	 */
	undo(revert: Revert): Edit | null {
		this.checkpoint();
		return step(this.undoStack, this.redoStack, revert);
	}

	/** Redoes the latest undone group, like undo(). */
	redo(revert: Revert): Edit | null {
		this.checkpoint();
		return step(this.redoStack, this.undoStack, revert);
	}

	/** Every group which undo or redo could still revert. */
	groups(): HistoryGroup[] {
		return [
			...(this.current ? [this.current] : []),
			...this.undoStack,
			...this.redoStack,
		];
	}

	/**
	 * Adds an edit to the latest group. Returns false if there is none which
	 * it can join: right after an undo, the latest is not what came before.
	 */
	[_join](edit: Edit, id: EditId, mark: number): boolean {
		const group = this.current ?? this.undoStack[this.undoStack.length - 1];
		if (!group || group.skipped || this.redoStack.length) {
			return false;
		} else if (!this.current) {
			this.current = this.undoStack.pop();
		}

		group.extend(id);
		// Something from outside in between makes the change more than the
		// group's own, so undoing it goes by the ids alone.
		group.edit = group.edit !== null && group.mark === mark
			? group.edit.compose(edit)
			: null;
		return true;
	}
}

function step(
	from: HistoryGroup[],
	to: HistoryGroup[],
	revert: Revert,
): Edit | null {
	for (let group = from.pop(); group; group = from.pop()) {
		to.push(group);
		if (group.skipped) {
			// Passed over the other way, so it never moved: back it goes.
			group.skipped = false;
			continue;
		}

		const result = revert(group);
		if (result) {
			group.add(result.id);
			group.edit = compact(result.edit);
			group.mark = result.mark;
			return result.edit;
		}

		group.skipped = true;
	}

	return null;
}
