import type {SelectionRange} from "./contentarea.js";
import {Edit} from "./edit.js";
import {EditHistory} from "./history.js";
import {Keyer} from "./keyer.js";

const _value = Symbol.for("EditableState._value");
const _history = Symbol.for("EditableState._history");
const _keyer = Symbol.for("EditableState._keyer");
const _selection = Symbol.for("EditableState._selection");
const _source = Symbol.for("EditableState._source");

export type {SelectionRange};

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

export class EditableState {
	declare [_value]: string;
	declare [_history]: EditHistory;
	declare [_keyer]: Keyer;
	declare [_selection]: SelectionRange | undefined;
	declare [_source]: string | null;
	constructor(options?: {value?: string}) {
		this[_value] = options?.value ?? "";
		this[_history] = new EditHistory();
		this[_keyer] = new Keyer();
		this[_selection] = undefined;
		this[_source] = null;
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
		this[_value] = edit.apply(this[_value]);
		this[_keyer].transform(edit);
		if (recordHistory && source !== "history") {
			this[_history].append(edit);
		}
		this[_selection] = selectionRangeFromEdit(edit);
		this[_source] = source ?? null;
	}

	setValue(
		newValue: string,
		options?: string | {source?: string; history?: boolean},
	): void {
		const edit = Edit.diff(this[_value], newValue);
		this.applyEdit(edit, options);
	}

	undo(): boolean {
		const edit = this[_history].undo();
		if (!edit) return false;
		this.applyEdit(edit, "history");
		return true;
	}

	redo(): boolean {
		const edit = this[_history].redo();
		if (!edit) return false;
		this.applyEdit(edit, "history");
		return true;
	}

	canUndo(): boolean {
		return this[_history].canUndo();
	}

	canRedo(): boolean {
		return this[_history].canRedo();
	}

	checkpoint(): void {
		this[_history].checkpoint();
	}

	reset(value = ""): void {
		this[_value] = value;
		this[_history] = new EditHistory();
		this[_keyer] = new Keyer();
		this[_selection] = undefined;
		this[_source] = "reset";
	}
}
