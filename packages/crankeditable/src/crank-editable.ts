import {createElement} from "@b9g/crank/crank.js";
import type {
	Children,
	Context,
	Element as CrankElement,
} from "@b9g/crank/crank.js";
import {
	ContentAreaElement,
	type ContentEvent,
} from "@b9g/revise/contentarea.js";
import type {SelectionRange} from "@b9g/revise/contentarea.js";
import {EditableState} from "@b9g/revise/state.js";

export type {SelectionRange};
export {ContentAreaElement, EditableState};

export interface EditableProps {
	state: EditableState;
	children: Children;
}

/** @deprecated Use `Editable` instead. */
export type CrankEditableProps = EditableProps;

/**
 * How an edit came about, from the input type of the `beforeinput` event
 * which caused it: "type" for typing and deleting, "paste", "drop", "cut",
 * "compose" for an input method, "replace" for autocorrect and spelling
 * suggestions, or the input type itself for anything else.
 */
export function sourceOfInput(inputType: string): string {
	switch (inputType) {
		case "insertFromPaste":
		case "insertFromPasteAsQuotation":
		case "insertFromYank":
			return "paste";
		case "insertFromDrop":
		case "deleteByDrag":
			return "drop";
		case "deleteByCut":
			return "cut";
		case "insertCompositionText":
		case "deleteCompositionText":
		case "insertFromComposition":
			return "compose";
		case "insertReplacementText":
			return "replace";
	}

	return inputType.startsWith("insert") || inputType.startsWith("delete")
		? "type"
		: inputType;
}

export function *Editable(this: Context<EditableProps>, {
	state,
	children,
}: EditableProps): Generator<CrankElement> {
	// Ensure the custom element is registered
	if (!customElements.get("content-area")) {
		customElements.define("content-area", ContentAreaElement);
	}

	let lastEditSelection: SelectionRange | undefined;
	let pendingSelection: SelectionRange | undefined;
	let historySelection: SelectionRange | undefined;
	let area: ContentAreaElement | undefined;
	// How the next edit comes about, from the beforeinput before it.
	let input: string | undefined;
	// connectedCallback calls validate() with source=null before this.after()
	// can call el.source("render"). Skip that initial contentchange.
	let initial = true;

	const dispatchStateChange = () => {
		this.dispatchEvent(new Event("statechange", {bubbles: true}));
	};

	// contentchange: preventDefault, apply edit to state, notify parent
	this.addEventListener("contentchange", (ev: ContentEvent) => {
		const {edit, source} = ev.detail;
		if (source === "render") {
			return;
		}

		if (initial) {
			// connectedCallback fires validate() before this.after() can call
			// source("render"). The content-area and state already have the
			// same value, so just ignore this event entirely.
			initial = false;
			return;
		}

		// Capture the DOM selection BEFORE preventDefault reverts the DOM.
		// This is the browser's actual cursor position after the user's edit.
		const target = ev.target as ContentAreaElement;
		pendingSelection = target.getSelectionRange();

		ev.preventDefault();
		state.applyEdit(edit, input === undefined ? undefined : {source: input});
		input = undefined;
		lastEditSelection = pendingSelection;
		dispatchStateChange();
	});

	const recordPendingMutations = () => {
		if (area && area.isConnected) {
			area.getSelectionRange();
		}
	};
	this.addEventListener("keydown", recordPendingMutations, {capture: true});
	this.addEventListener("beforeinput", recordPendingMutations, {capture: true});

	// beforeinput: intercept browser undo/redo
	this.addEventListener("beforeinput", (ev: Event) => {
		const {inputType} = ev as InputEvent;
		input = sourceOfInput(inputType);
		switch (inputType) {
			case "historyUndo": {
				ev.preventDefault();
				input = undefined;
				if (state.undo()) {
					historySelection = lastEditSelection = state.selection;
					dispatchStateChange();
				}
				break;
			}
			case "historyRedo": {
				ev.preventDefault();
				input = undefined;
				if (state.redo()) {
					historySelection = lastEditSelection = state.selection;
					dispatchStateChange();
				}
				break;
			}
		}
	});

	// keydown: Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Ctrl+Y
	this.addEventListener("keydown", (ev: Event) => {
		const kev = ev as KeyboardEvent;
		const mod = kev.metaKey || kev.ctrlKey;
		if (!mod) return;

		let handled = false;
		if (kev.key === "z" || kev.key === "Z") {
			kev.preventDefault();
			handled = !!(kev.shiftKey ? state.redo() : state.undo());
		} else if (kev.key === "y" && kev.ctrlKey && !kev.metaKey) {
			kev.preventDefault();
			handled = !!state.redo();
		}

		if (handled) {
			historySelection = lastEditSelection = state.selection;
			dispatchStateChange();
		}
	});

	// selectionchange: checkpoint when cursor moves without editing
	const onselectionchange = () => {
		if (!area) return;

		const sel = area.getSelectionRange();
		if (liveSelectionRange(area)) {
			state.select(sel);
		}

		if (
			lastEditSelection &&
			(lastEditSelection.start !== sel.start ||
				lastEditSelection.end !== sel.end)
		) {
			state.checkpoint();
		}
		lastEditSelection = sel;
	};

	document.addEventListener("selectionchange", onselectionchange);
	this.cleanup(() => {
		document.removeEventListener("selectionchange", onselectionchange);
	});

	for ({state, children} of this) {
		// After a remote edit, the state has moved the selection with the text
		// around it; the DOM still has it at the old index.
		const live = area && liveSelectionRange(area);
		const selectionRange =
			pendingSelection ??
			historySelection ??
			(live && state.source === "remote" && state.selection
				? state.selection
				: live);
		pendingSelection = undefined;
		historySelection = undefined;

		this.after((el: ContentAreaElement) => {
			area = el;

			// Always mark DOM mutations from re-renders so contentchange
			// fires with source "render" and is ignored by our handler.
			el.source("render");

			if (selectionRange) {
				el.setSelectionRange(
					selectionRange.start,
					selectionRange.end,
					selectionRange.direction,
				);

				// Scroll cursor into view
				const sel = document.getSelection();
				if (sel && sel.focusNode) {
					const focusEl = sel.focusNode.nodeType === Node.ELEMENT_NODE
						? (sel.focusNode as Element)
						: sel.focusNode.parentElement;
					if (focusEl) {
						focusEl.scrollIntoView({block: "nearest", inline: "nearest"});
					}
				}
			}
		});

		yield createElement("content-area", null, children);
	}
}

function liveSelectionRange(
	area: ContentAreaElement,
): SelectionRange | undefined {
	const selection = document.getSelection();
	if (
		!selection ||
		!selection.anchorNode ||
		!selection.focusNode ||
		!area.contains(selection.anchorNode) ||
		!area.contains(selection.focusNode)
	) {
		return undefined;
	}

	const anchor = area.indexAt(selection.anchorNode, selection.anchorOffset);
	const focus = area.indexAt(selection.focusNode, selection.focusOffset);
	if (anchor === focus) {
		return {start: anchor, end: anchor, direction: "none"};
	} else if (anchor < focus) {
		return {start: anchor, end: focus, direction: "forward"};
	}

	return {start: focus, end: anchor, direction: "backward"};
}

/** @deprecated Use `Editable` instead. */
export const CrankEditable = Editable;

declare global {
	module Crank {
		interface EventMap {
			contentchange: ContentEvent;
			statechange: Event;
		}
	}
}
