import type {Edit} from "./edit.js";
import type {ReplicaId} from "./replica.js";

const _edit = Symbol.for("EditHistory._edit");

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

/** The ids of the edits which undoing or redoing a step reverts. */
export type HistoryGroup = ReplicaId[];

/**
 * Which edits undo and redo take back, as groups of ids in the log of an
 * EditableState. The log holds the edits themselves.
 *
 * Consecutive simple edits, such as typing, go in one group until a
 * checkpoint. Undoing a group reverts its edits, and the edit which did the
 * reverting becomes the group on the redo stack, so that redoing reverts the
 * undo.
 */
export class EditHistory {
	current: HistoryGroup | undefined;
	undoStack: HistoryGroup[];
	redoStack: HistoryGroup[];

	/** The edits of the current group composed, to decide what joins it. */
	declare [_edit]: Edit | undefined;

	constructor() {
		this.current = undefined;
		this.undoStack = [];
		this.redoStack = [];
		this[_edit] = undefined;
	}

	checkpoint(): void {
		if (this.current) {
			this.undoStack.push(this.current);
			this.current = undefined;
			this[_edit] = undefined;
		}
	}

	/** Records a local edit with the id it was given in the log. */
	append(edit: Edit, id: ReplicaId): void {
		if (isNoop(edit)) {
			return;
		} else if (this.redoStack.length) {
			this.redoStack.length = 0;
		}

		const previous = this[_edit];
		if (this.current && previous) {
			if (!isComplex(previous) && !isComplex(edit)) {
				this.current.push(id);
				this[_edit] = previous.compose(edit);
				return;
			}

			this.checkpoint();
		}

		this.current = [id];
		this[_edit] = edit;
	}

	canUndo(): boolean {
		return !!(this.current || this.undoStack.length);
	}

	canRedo(): boolean {
		return !!this.redoStack.length;
	}

	/**
	 * Undoes the latest group which `revert` can take back. `revert` returns
	 * the id of the edit which reverted the group, or null if there was
	 * nothing left of it to revert, in which case the next group is tried.
	 */
	undo(revert: (group: HistoryGroup) => ReplicaId | null): boolean {
		this.checkpoint();
		return step(this.undoStack, this.redoStack, revert);
	}

	/** Redoes the latest undone group, like undo(). */
	redo(revert: (group: HistoryGroup) => ReplicaId | null): boolean {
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
}

function step(
	from: HistoryGroup[],
	to: HistoryGroup[],
	revert: (group: HistoryGroup) => ReplicaId | null,
): boolean {
	for (let group = from.pop(); group; group = from.pop()) {
		const id = revert(group);
		if (id) {
			to.push([id]);
			return true;
		}

		// Nothing is left of it to revert, such as text which someone else
		// has since deleted.
		to.push(group);
	}

	return false;
}
