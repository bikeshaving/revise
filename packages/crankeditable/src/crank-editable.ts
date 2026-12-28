import {Copy, createElement} from "@b9g/crank/crank.js";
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
import {Edit} from "@b9g/revise/edit.js";
import {EditableState, mapSelection} from "@b9g/revise/state.js";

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
 * "compose" for an IME, "replace" for autocorrect and spelling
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
	// The selection on the page as this last knew it, and the text it was in.
	// The browser says that a selection has changed a moment after it has, and
	// a render can come before then.
	let known: SelectionRange | undefined;
	let rendered = "";
	// How the next edit comes about, from the beforeinput before it.
	let input: string | undefined;
	// connectedCallback calls validate() with source=null before this.after()
	// can call el.source("render"). Skip that initial contentchange.
	let initial = true;
	// While an IME is composing, the page is left as it is, because
	// any change to the text or the selection would cut the composition short.
	// The state holds the edits of others until then. This is the state, and
	// its value when the composition began.
	let composition: {state: EditableState; value: string} | undefined;

	const dispatchStateChange = () => {
		this.dispatchEvent(new Event("statechange", {bubbles: true}));
	};

	// What the state has thrown, such as from the app's own `send`. The page has
	// to be brought up to date with the state before anyone hears of it.
	const errors: unknown[] = [];
	const attempt = <T>(run: () => T): T | undefined => {
		try {
			return run();
		} catch (err) {
			errors.push(err);
			return undefined;
		}
	};

	const reportErrors = () => {
		for (const error of errors.splice(0)) {
			const event = new CustomEvent("stateerror", {
				bubbles: true,
				cancelable: true,
				detail: {error},
			});
			this.dispatchEvent(event);
			if (!event.defaultPrevented) {
				reportError(error);
			}
		}
	};

	/** Takes the edits held for a composition. Returns whether any changed it. */
	const resume = (state: EditableState): boolean => {
		const {value} = state;
		attempt(() => state.resume());
		return state.value !== value;
	};

	const stepHistory = (kind: "undo" | "redo") => {
		const {value} = state;
		if (attempt(() => state[kind]()) || state.value !== value) {
			historySelection = lastEditSelection = state.selection;
			dispatchStateChange();
		}

		reportErrors();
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
		let applied = edit;
		if (composition && composition.value !== state.value) {
			// The program changed the value during the composition.
			[applied] = edit.transform(Edit.diff(composition.value, state.value));
		}

		attempt(() =>
			state.applyEdit(
				applied,
				input === undefined ? undefined : {source: input},
			));
		input = undefined;
		if (composition) {
			// The composition is over: this is what it wrote.
			composition = undefined;
			state.select(pendingSelection);
			if (resume(state)) {
				pendingSelection = state.selection;
			}
		}

		lastEditSelection = pendingSelection;
		dispatchStateChange();
		reportErrors();
	});

	this.addEventListener("compositionstart", () => {
		if (!composition) {
			composition = {state, value: state.value};
			state.pause();
		}
	});
	this.addEventListener("compositionend", () => {
		// The area reports what was written a moment after this, unless nothing
		// was, or another composition follows straight on.
		setTimeout(() => setTimeout(() => {
			if (composition && !area?.composing) {
				const {state} = composition;
				if (resume(state)) {
					composition = undefined;
					dispatchStateChange();
				} else {
					this.refresh(() => {
						composition = undefined;
					});
				}

				reportErrors();
			}
		}));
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
				stepHistory("undo");
				break;
			}
			case "historyRedo": {
				ev.preventDefault();
				input = undefined;
				stepHistory("redo");
				break;
			}
		}
	});

	// keydown: Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Ctrl+Y
	this.addEventListener("keydown", (ev: Event) => {
		const kev = ev as KeyboardEvent;
		if (kev.isComposing) return;
		const mod = kev.metaKey || kev.ctrlKey;
		if (!mod) return;

		if (kev.key === "z" || kev.key === "Z") {
			kev.preventDefault();
			stepHistory(kev.shiftKey ? "redo" : "undo");
		} else if (kev.key === "y" && kev.ctrlKey && !kev.metaKey) {
			kev.preventDefault();
			stepHistory("redo");
		}
	});

	// selectionchange: checkpoint when cursor moves without editing
	const onselectionchange = () => {
		if (!area || composition) return;

		const sel = area.getSelectionRange();
		known = liveSelectionRange(area);
		if (known) {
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
		if (composition) {
			resume(composition.state);
			composition = undefined;
			setTimeout(reportErrors);
		}
	});

	for ({state, children} of this) {
		if (composition) {
			if (composition.state === state) {
				yield createElement(Copy);
				continue;
			}

			resume(composition.state);
			composition = undefined;
			// Not during the render: whoever hears of it may well render again.
			setTimeout(reportErrors);
		}

		// After a remote edit, the state has moved the selection with the text
		// around it; the DOM still has it at the old index.
		const live = area && liveSelectionRange(area);
		let selectionRange = pendingSelection ?? historySelection ?? live;
		let isHeard = true;
		if (live && selectionRange === live && state.source === "remote") {
			if (!isSameRange(live, known)) {
				// The state has yet to hear of it, and there may be another render
				// before it does.
				isHeard = false;
				selectionRange = mapSelection(live, Edit.diff(rendered, state.value));
			} else if (state.selection) {
				selectionRange = state.selection;
			}
		}

		// Follow what the user does here. Someone reading elsewhere in the
		// document stays there when another person edits it.
		const isOwn = !!(pendingSelection ?? historySelection);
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
				if (isOwn && sel && sel.focusNode) {
					const focusEl = sel.focusNode.nodeType === Node.ELEMENT_NODE
						? (sel.focusNode as Element)
						: sel.focusNode.parentElement;
					if (focusEl) {
						focusEl.scrollIntoView({block: "nearest", inline: "nearest"});
					}
				}
			}

			known = isHeard ? liveSelectionRange(el) : undefined;
			rendered = state.value;
		});

		yield createElement("content-area", null, children);
	}
}

function isSameRange(
	a: SelectionRange,
	b: SelectionRange | undefined,
): boolean {
	return !!b &&
		a.start === b.start &&
		a.end === b.end &&
		a.direction === b.direction;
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
