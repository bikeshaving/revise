import type {SelectionRange} from "./contentarea.js";
import {Edit} from "./edit.js";
import {EditHistory} from "./history.js";
import {Keyer} from "./keyer.js";
import {Replica} from "./replica.js";
import type {ReplicaId, ReplicaMessage, ReplicaSnapshot} from "./replica.js";

const _value = Symbol.for("EditableState._value");
const _history = Symbol.for("EditableState._history");
const _keyer = Symbol.for("EditableState._keyer");
const _selection = Symbol.for("EditableState._selection");
const _source = Symbol.for("EditableState._source");
const _replica = Symbol.for("EditableState._replica");
const _send = Symbol.for("EditableState._send");
const _reverts = Symbol.for("EditableState._reverts");
const _publish = Symbol.for("EditableState._publish");
const _revert = Symbol.for("EditableState._revert");
const _generation = Symbol.for("EditableState._generation");
const _canRevertCache = Symbol.for("EditableState._canRevertCache");
const _canRevertGeneration = Symbol.for("EditableState._canRevertGeneration");
const _canRevert = Symbol.for("EditableState._canRevert");

export type {SelectionRange};
export type {ReplicaMessage, ReplicaSnapshot};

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

	/**
	 * Joins a document already being edited, from another copy's
	 * `replica.snapshot()`, instead of starting from `value`. Needs a site.
	 */
	snapshot?: ReplicaSnapshot;
}

export class EditableState {
	declare [_value]: string;
	declare [_history]: EditHistory;
	declare [_keyer]: Keyer;
	declare [_selection]: SelectionRange | undefined;
	declare [_source]: string | null;
	declare [_replica]: Replica | undefined;
	declare [_send]: ((message: ReplicaMessage) => void) | undefined;

	/**
	 * For each group of edits in the history, the ids of the edits which
	 * undoing or redoing it should revert: at first the group's own edits,
	 * then whichever edit last undid or redid them.
	 */
	declare [_reverts]: WeakMap<Edit, ReplicaId[]>;

	/** Changes on every change to the value or the history. */
	declare [_generation]: number;
	declare [_canRevertCache]: Map<string, boolean>;
	declare [_canRevertGeneration]: number;

	constructor(options?: EditableStateOptions) {
		this[_reverts] = new WeakMap<Edit, ReplicaId[]>();
		this[_generation] = 0;
		this[_canRevertCache] = new Map<string, boolean>();
		this[_canRevertGeneration] = -1;
		if (options?.snapshot && options.site == null) {
			throw new Error("EditableState needs a site to join from a snapshot");
		}

		this[_value] = options?.snapshot
			? options.snapshot.value
			: options?.value ?? "";
		this[_history] = new EditHistory();
		this[_keyer] = new Keyer();
		this[_selection] = undefined;
		this[_source] = null;
		this[_send] = options?.send;
		if (options?.site != null) {
			this[_replica] = options.snapshot
				? Replica.from(options.site, options.snapshot)
				: new Replica(options.site, this[_value]);
		}
	}

	get value(): string {
		return this[_value];
	}

	get history(): EditHistory {
		return this[_history];
	}

	get keyer(): Keyer {
		return this[_keyer];
	}

	get selection(): SelectionRange | undefined {
		return this[_selection];
	}

	get source(): string | null {
		return this[_source];
	}

	/** The replica which syncs this document, if a site was given. */
	get replica(): Replica | undefined {
		return this[_replica];
	}

	applyEdit(
		edit: Edit,
		options?: string | {source?: string; history?: boolean},
	): void {
		let source: string | undefined;
		let recordHistory = true;
		if (typeof options === "string") {
			source = options;
		} else if (options) {
			source = options.source;
			recordHistory = options.history ?? true;
		}

		edit = edit.normalize();
		this[_generation]++;
		const message = this[_publish](edit);
		this[_value] = edit.apply(this[_value]);
		this[_keyer].transform(edit);
		if (recordHistory && source !== "history") {
			const previous = this[_history].current;
			this[_history].append(edit);
			const current = this[_history].current;
			if (message && current) {
				// The history composes consecutive simple edits into one group.
				const grouped = current !== edit && previous
					? this[_reverts].get(previous)
					: undefined;
				this[_reverts].set(current, [...(grouped ?? []), message.id]);
			}
		}
		this[_selection] = selectionRangeFromEdit(edit);
		this[_source] = source ?? null;
	}

	/**
	 * Takes a message from another copy of the document. Returns whether the
	 * value changed.
	 *
	 * The selection moves with the text around it, instead of jumping to the
	 * remote change, and the local history keeps its place.
	 */
	receive(message: ReplicaMessage): boolean {
		if (!this[_replica]) {
			throw new Error("EditableState needs a site to receive messages");
		}

		const edit = this[_replica].receive(message);
		if (!edit) {
			return false;
		}

		// Local edits on either side of a remote edit are not grouped.
		this[_generation]++;
		this[_history].checkpoint();
		this[_value] = this[_replica].value;
		this[_keyer].transform(edit);
		if (this[_selection]) {
			this[_selection] = mapSelection(this[_selection], edit);
		}
		this[_source] = "remote";
		return true;
	}

	/**
	 * Records where the selection is, so that remote edits can move it with
	 * the text around it. Editable calls this as the selection changes.
	 */
	select(selection: SelectionRange | undefined): void {
		this[_selection] = selection && {...selection};
	}

	setValue(
		newValue: string,
		options?: string | {source?: string; history?: boolean},
	): void {
		const edit = Edit.diff(this[_value], newValue);
		this.applyEdit(edit, options);
	}

	undo(): boolean {
		if (this[_replica]) {
			return this[_revert](
				() => this[_history].undo() && this[_history].redoStack.at(-1),
			);
		}

		const edit = this[_history].undo();
		if (!edit) return false;
		this.applyEdit(edit, "history");
		return true;
	}

	redo(): boolean {
		if (this[_replica]) {
			return this[_revert](
				() => this[_history].redo() && this[_history].undoStack.at(-1),
			);
		}

		const edit = this[_history].redo();
		if (!edit) return false;
		this.applyEdit(edit, "history");
		return true;
	}

	/**
	 * Whether undo() would change anything. With a site, a group whose text
	 * others have since taken back has nothing to undo, and doesn't count.
	 */
	canUndo(): boolean {
		if (!this[_replica]) {
			return this[_history].canUndo();
		}

		const {current, undoStack} = this[_history];
		return this[_canRevert]("undo", [
			...(current ? [current] : []),
			...undoStack.slice().reverse(),
		]);
	}

	/** Whether redo() would change anything. */
	canRedo(): boolean {
		if (!this[_replica]) {
			return this[_history].canRedo();
		}

		return this[_canRevert]("redo", this[_history].redoStack.slice().reverse());
	}

	checkpoint(): void {
		this[_history].checkpoint();
	}

	/**
	 * Starts over with a new value and an empty history. With a site, this
	 * also starts a new replica, so every copy of the document must reset to
	 * the same value.
	 */
	reset(value = ""): void {
		if (this[_replica]) {
			this[_replica] = new Replica(this[_replica].site, value);
		}

		this[_generation]++;
		this[_value] = value;
		this[_history] = new EditHistory();
		this[_keyer] = new Keyer();
		this[_selection] = undefined;
		this[_source] = "reset";
	}

	/** Passes a local edit to the replica and sends its message. */
	[_publish](edit: Edit): ReplicaMessage | undefined {
		if (!this[_replica] || edit.parts.length === 1) {
			return undefined;
		}

		const message = this[_replica].edit(edit);
		this[_send]?.(message);
		return message;
	}

	/**
	 * Undoes or redoes the next group in the history with the replica, which
	 * leaves everyone else's edits in place. Skips groups which have nothing
	 * left to revert, such as text which someone else has since deleted.
	 */
	[_revert](next: () => Edit | false | undefined): boolean {
		this[_generation]++;
		for (let group = next(); group; group = next()) {
			const ids = this[_reverts].get(group);
			const edit = ids && this[_replica]!.revert(ids);
			if (edit) {
				const message = this[_publish](edit)!;
				this[_reverts].set(group, [message.id]);
				this[_value] = this[_replica]!.value;
				this[_keyer].transform(edit);
				this[_selection] = selectionRangeFromEdit(edit);
				this[_source] = "history";
				return true;
			}
		}

		return false;
	}

	[_canRevert](kind: string, groups: Edit[]): boolean {
		if (this[_canRevertGeneration] !== this[_generation]) {
			this[_canRevertCache].clear();
			this[_canRevertGeneration] = this[_generation];
		}

		let result = this[_canRevertCache].get(kind);
		if (result === undefined) {
			result = groups.some((group) => {
				const ids = this[_reverts].get(group);
				return !!ids && !!this[_replica]!.revert(ids);
			});
			this[_canRevertCache].set(kind, result);
		}

		return result;
	}
}
