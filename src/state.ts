import {Edit} from "./edit.js";
import {EditHistory} from "./history.js";
import {Keyer} from "./keyer.js";
import {Replica} from "./replica.js";
import type {ReplicaId, ReplicaMessage} from "./replica.js";
import type {SelectionRange} from "./contentarea.js";

export type {SelectionRange};
export type {ReplicaMessage};

export function selectionRangeFromEdit(edit: Edit): SelectionRange | undefined {
	const ops = edit.operations();
	let newIndex = 0;
	let start: number | undefined;
	let end: number | undefined;

	for (const op of ops) {
		switch (op.type) {
			case "retain":
				newIndex += op.end - op.start;
				break;
			case "delete":
				if (start === undefined) start = newIndex;
				end = newIndex;
				break;
			case "insert":
				if (start === undefined) start = newIndex;
				newIndex += op.value.length;
				end = newIndex;
				break;
		}
	}

	if (start === undefined) return undefined;

	return {start: start!, end: end!, direction: "none"};
}

/**
 * Where `index` in the old text ends up after `edit`. An index inside
 * deleted text moves to where the deletion was. An index where text is
 * inserted stays before the insertion, unless `after` is true.
 */
function mapIndex(edit: Edit, index: number, after: boolean): number {
	let oldIndex = 0;
	let newIndex = 0;
	for (const op of edit.operations()) {
		if (op.type === "insert") {
			if (index === oldIndex && !after) {
				return newIndex;
			}

			newIndex += op.value.length;
		} else {
			const length = op.end - op.start;
			if (index < oldIndex + length) {
				return op.type === "retain" ? newIndex + index - oldIndex : newIndex;
			}

			oldIndex += length;
			if (op.type === "retain") {
				newIndex += length;
			}
		}
	}

	return newIndex + index - oldIndex;
}

/**
 * Moves a selection through an edit which someone else made. Text inserted
 * at either end of a range stays outside it, and text inserted at a caret
 * goes after the caret.
 */
export function mapSelection(
	selection: SelectionRange,
	edit: Edit,
): SelectionRange {
	if (selection.start === selection.end) {
		const index = mapIndex(edit, selection.start, false);
		return {start: index, end: index, direction: selection.direction};
	}

	const start = mapIndex(edit, selection.start, true);
	const end = Math.max(start, mapIndex(edit, selection.end, false));
	return {start, end, direction: selection.direction};
}

export interface EditableStateOptions {
	value?: string;
	/**
	 * Turns on collaboration. A name for this copy of the document which no
	 * other copy uses. Every copy must start from the same value.
	 */
	site?: string;
	/** Called with the message for each local edit, to send to other copies. */
	send?: (message: ReplicaMessage) => void;
}

export class EditableState {
	#value: string;
	#history: EditHistory;
	#keyer: Keyer;
	#selection: SelectionRange | undefined;
	#source: string | null;
	#replica: Replica | undefined;
	#send: ((message: ReplicaMessage) => void) | undefined;
	/**
	 * For each group of edits in the history, the ids of the edits which
	 * undoing or redoing it should revert: at first the group's own edits,
	 * then whichever edit last undid or redid them.
	 */
	#reverts = new WeakMap<Edit, Array<ReplicaId>>();

	get value(): string { return this.#value; }
	get history(): EditHistory { return this.#history; }
	get keyer(): Keyer { return this.#keyer; }
	get selection(): SelectionRange | undefined { return this.#selection; }
	get source(): string | null { return this.#source; }
	/** The replica which syncs this document, if a site was given. */
	get replica(): Replica | undefined { return this.#replica; }

	constructor(options?: EditableStateOptions) {
		this.#value = options?.value ?? "";
		this.#history = new EditHistory();
		this.#keyer = new Keyer();
		this.#selection = undefined;
		this.#source = null;
		this.#send = options?.send;
		if (options?.site != null) {
			this.#replica = new Replica(options.site, this.#value);
		}
	}

	applyEdit(edit: Edit, options?: string | {source?: string; history?: boolean}): void {
		let source: string | undefined;
		let recordHistory = true;
		if (typeof options === "string") {
			source = options;
		} else if (options) {
			source = options.source;
			recordHistory = options.history ?? true;
		}

		edit = edit.normalize();
		const message = this.#publish(edit);
		this.#value = edit.apply(this.#value);
		this.#keyer.transform(edit);
		if (recordHistory && source !== "history") {
			const previous = this.#history.current;
			this.#history.append(edit);
			const current = this.#history.current;
			if (message && current) {
				// The history composes consecutive simple edits into one group.
				const grouped = current !== edit && previous ? this.#reverts.get(previous) : undefined;
				this.#reverts.set(current, [...(grouped ?? []), message.id]);
			}
		}
		this.#selection = selectionRangeFromEdit(edit);
		this.#source = source ?? null;
	}

	/** Passes a local edit to the replica and sends its message. */
	#publish(edit: Edit): ReplicaMessage | undefined {
		if (!this.#replica || edit.parts.length === 1) {
			return undefined;
		}

		const message = this.#replica.edit(edit);
		this.#send?.(message);
		return message;
	}

	/**
	 * Takes a message from another copy of the document. Returns whether the
	 * value changed.
	 *
	 * The selection moves with the text around it, instead of jumping to the
	 * remote change, and the local history keeps its place.
	 */
	receive(message: ReplicaMessage): boolean {
		if (!this.#replica) {
			throw new Error("EditableState needs a site to receive messages");
		}

		const edit = this.#replica.receive(message);
		if (!edit) {
			return false;
		}

		// Local edits on either side of a remote edit are not grouped.
		this.#history.checkpoint();
		this.#value = this.#replica.value;
		this.#keyer.transform(edit);
		if (this.#selection) {
			this.#selection = mapSelection(this.#selection, edit);
		}
		this.#source = "remote";
		return true;
	}

	setValue(newValue: string, options?: string | {source?: string; history?: boolean}): void {
		const edit = Edit.diff(this.#value, newValue);
		this.applyEdit(edit, options);
	}

	undo(): boolean {
		if (this.#replica) {
			return this.#revert(() => this.#history.undo() && this.#history.redoStack.at(-1));
		}

		const edit = this.#history.undo();
		if (!edit) return false;
		this.applyEdit(edit, "history");
		return true;
	}

	redo(): boolean {
		if (this.#replica) {
			return this.#revert(() => this.#history.redo() && this.#history.undoStack.at(-1));
		}

		const edit = this.#history.redo();
		if (!edit) return false;
		this.applyEdit(edit, "history");
		return true;
	}

	/**
	 * Undoes or redoes the next group in the history with the replica, which
	 * leaves everyone else's edits in place. Skips groups which have nothing
	 * left to revert, such as text which someone else has since deleted.
	 */
	#revert(next: () => Edit | false | undefined): boolean {
		for (let group = next(); group; group = next()) {
			const ids = this.#reverts.get(group);
			const edit = ids && this.#replica!.revert(ids);
			if (edit) {
				const message = this.#publish(edit)!;
				this.#reverts.set(group, [message.id]);
				this.#value = this.#replica!.value;
				this.#keyer.transform(edit);
				this.#selection = selectionRangeFromEdit(edit);
				this.#source = "history";
				return true;
			}
		}

		return false;
	}

	canUndo(): boolean {
		return this.#history.canUndo();
	}

	canRedo(): boolean {
		return this.#history.canRedo();
	}

	checkpoint(): void {
		this.#history.checkpoint();
	}

	/**
	 * Starts over with a new value and an empty history. With a site, this
	 * also starts a new replica, so every copy of the document must reset to
	 * the same value.
	 */
	reset(value: string = ""): void {
		if (this.#replica) {
			this.#replica = new Replica(this.#replica.site, value);
		}

		this.#value = value;
		this.#history = new EditHistory();
		this.#keyer = new Keyer();
		this.#selection = undefined;
		this.#source = "reset";
	}
}
