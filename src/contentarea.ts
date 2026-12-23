/// <reference lib="dom" />
import {Edit} from "./edit.js";

// ContentAreaElement private property symbols
const _cache = Symbol.for("ContentArea._cache");
const _observer = Symbol.for("ContentArea._observer");
const _onselectionchange = Symbol.for("ContentArea._onselectionchange");
const _value = Symbol.for("ContentArea._value");
const _selectionRange = Symbol.for("ContentArea._selectionRange");
const _staleValue = Symbol.for("ContentArea._staleValue");
const _staleSelectionRange = Symbol.for("ContentArea._slateSelectionRange");
const _compositionBuffer = Symbol.for("ContentArea._compositionBuffer");
const _compositionStartValue = Symbol.for("ContentArea._compositionStartValue");
const _compositionSelectionRange =
	Symbol.for("ContentArea._compositionSelectionRange");

export class ContentAreaElement extends HTMLElement {
	declare [_cache]: NodeInfoCache;
	declare [_observer]: MutationObserver;
	declare [_onselectionchange]: () => void;
	declare [_value]: string;
	declare [_selectionRange]: SelectionRange;
	declare [_staleValue]: string | undefined;
	declare [_staleSelectionRange]: SelectionRange | undefined;
	declare [_compositionBuffer]: MutationRecord[] | undefined;
	declare [_compositionStartValue]: string | undefined;
	declare [_compositionSelectionRange]: SelectionRange | undefined;
	constructor() {
		super();
		this[_cache] = new Map();
		this[_observer] = new MutationObserver((records) => {
			validate(this, records);
		});
		this[_onselectionchange] = () => {
			this[_selectionRange] = getSelectionRange(this);
		};
		const recordPendingMutations = () => {
			if (this.isConnected) {
				validate(this);
			}
		};
		this.addEventListener("keydown", recordPendingMutations, true);
		this.addEventListener("beforeinput", recordPendingMutations, true);

		this[_value] = "";
		this[_selectionRange] = {start: 0, end: 0, direction: "none"};
		this[_staleValue] = undefined;
		this[_staleSelectionRange] = undefined;
		this[_compositionBuffer] = undefined;
		this[_compositionStartValue] = undefined;
		this[_compositionSelectionRange] = undefined;
	}

	get value(): string {
		validate(this);
		return this[_staleValue] == null ? this[_value] : this[_staleValue];
	}

	/**
	 * Whether the user is composing text with an input method. Until they are
	 * done there is no contentchange event for it, and changing the DOM or the
	 * selection would cut the composition short.
	 */
	get composing(): boolean {
		return this[_compositionBuffer] !== undefined;
	}

	get selectionStart(): number {
		validate(this);
		const range = this[_staleSelectionRange] || this[_selectionRange];
		return range.start;
	}

	set selectionStart(start: number) {
		validate(this);
		const {end, direction} = getSelectionRange(this);
		setSelectionRange(this, {start, end, direction});
	}

	get selectionEnd(): number {
		validate(this);
		const range = this[_staleSelectionRange] || this[_selectionRange];
		return range.end;
	}

	set selectionEnd(end: number) {
		validate(this);
		const {start, direction} = getSelectionRange(this);
		setSelectionRange(this, {start, end, direction});
	}

	get selectionDirection(): SelectionDirection {
		validate(this);
		const range = this[_staleSelectionRange] || this[_selectionRange];
		return range.direction;
	}

	set selectionDirection(direction: SelectionDirection) {
		validate(this);
		const {start, end} = getSelectionRange(this);
		setSelectionRange(this, {start, end, direction});
	}

	// Custom Element methods
	connectedCallback(): void {
		this[_observer].observe(this, {
			subtree: true,
			childList: true,
			characterData: true,
			characterDataOldValue: true,
			attributes: true,
			attributeOldValue: true,
			attributeFilter: [
				"data-content",
				"data-contentbefore",
				"data-contentafter",
			],
		});
		document.addEventListener(
			"selectionchange",
			this[_onselectionchange],
			// We use capture in an attempt to run before other event listeners.
			true,
		);

		validate(this);
		this[_onselectionchange]();

		// Composition event handling
		let processCompositionTimeout: ReturnType<typeof setTimeout> | undefined;
		this.addEventListener("compositionstart", () => {
			clearTimeout(processCompositionTimeout); // Cancel pending commit
			if (processCompositionTimeout == null) {
				this[_compositionBuffer] = [];
				this[_compositionStartValue] = this[_value];
				this[_compositionSelectionRange] = {...this[_selectionRange]};
			}

			processCompositionTimeout = undefined;
		});

		const processComposition = () => {
			processCompositionTimeout = undefined;
			if (this[_compositionBuffer] && this.isConnected) {
				validate(this);
			}

			const mutations = this[_compositionBuffer];
			const startValue = this[_compositionStartValue];
			const startRange = this[_compositionSelectionRange];
			this[_compositionBuffer] = undefined;
			this[_compositionStartValue] = undefined;
			this[_compositionSelectionRange] = undefined;
			if (mutations?.length && startValue !== undefined && startRange) {
				const edit = Edit.diff(startValue, this[_value], startRange.start);
				const ev = new ContentEvent("contentchange", {
					detail: {edit, source: null, mutations},
				});
				this.dispatchEvent(ev);
				this[_staleValue] = undefined;
				this[_staleSelectionRange] = undefined;
			}
		};

		this.addEventListener("compositionend", () => {
			clearTimeout(processCompositionTimeout);
			processCompositionTimeout = setTimeout(processComposition);
		});

		this.addEventListener("blur", () => {
			clearTimeout(processCompositionTimeout);
			processComposition();
		});

		this.addEventListener("keydown", (e) => {
			if (e.key === "Escape" && this[_compositionBuffer]) {
				clearTimeout(processCompositionTimeout);
				processComposition();
			}
		});
	}

	disconnectedCallback(): void {
		this[_cache].clear();
		this[_value] = "";
		this[_observer].disconnect();
		// JSDOM-based environments like Jest sometimes make the global document
		// null before calling the disconnectedCallback for some reason.
		if (document) {
			document.removeEventListener(
				"selectionchange",
				this[_onselectionchange],
				true,
			);
		}
	}

	getSelectionRange(): SelectionRange {
		validate(this);
		const range = this[_staleSelectionRange] || this[_selectionRange];
		return {...range};
	}

	setSelectionRange(
		start: number,
		end: number,
		direction: SelectionDirection = "none",
	): void {
		validate(this);
		setSelectionRange(this, {start, end, direction});
	}

	indexAt(node: Node | null, offset: number): number {
		validate(this);
		return indexAt(this, node, offset);
	}

	nodeOffsetAt(index: number): [Node | null, number] {
		validate(this);
		return nodeOffsetAt(this, index);
	}

	source(source: string | symbol | null): boolean {
		return validate(this, this[_observer].takeRecords(), source);
	}
}

export interface ContentEventDetail {
	edit: Edit;
	source: string | symbol | null;
	mutations: MutationRecord[];
}

export interface ContentEventInit extends CustomEventInit<ContentEventDetail> {}

const PreventDefaultSource = Symbol.for("ContentArea.PreventDefaultSource");

export class ContentEvent extends CustomEvent<ContentEventDetail> {
	constructor(typeArg: string, eventInit: ContentEventInit) {
		// Maybe we should do some runtime eventInit validation.
		super(typeArg, {bubbles: true, ...eventInit});
	}

	preventDefault(): void {
		if (this.defaultPrevented) {
			return;
		}

		super.preventDefault();
		const area = this.target as ContentAreaElement;
		area[_staleValue] = area[_value];
		area[_staleSelectionRange] = area[_selectionRange];
		const records = this.detail.mutations;
		for (let i = records.length - 1; i >= 0; i--) {
			const record = records[i];
			switch (record.type) {
				case "childList": {
					for (let j = 0; j < record.addedNodes.length; j++) {
						const node = record.addedNodes[j];
						if (node.parentNode) {
							node.parentNode.removeChild(node);
						}
					}

					for (let j = 0; j < record.removedNodes.length; j++) {
						const node = record.removedNodes[j];
						record.target.insertBefore(node, record.nextSibling);
					}
					break;
				}

				case "characterData": {
					if (record.oldValue !== null) {
						(record.target as CharacterData).data = record.oldValue;
					}
					break;
				}

				case "attributes": {
					if (record.oldValue === null) {
						(record.target as Element).removeAttribute(record.attributeName!);
					} else {
						(record.target as Element).setAttribute(
							record.attributeName!,
							record.oldValue,
						);
					}
					break;
				}
			}
		}

		const records1 = area[_observer].takeRecords();
		validate(area, records1, PreventDefaultSource);
	}
}

/** * NodeInfo.flags ***/
/** Whether the node is old. */
const IS_OLD = 1 << 0;

/** Whether the node’s info is still up-to-date. */
const IS_VALID = 1 << 1;

/** Whether the node has a styling of type display: block or similar. */
const IS_BLOCKLIKE = 1 << 2;

/** Whether the node is responsible for the newline before it. */
const PREPENDS_NEWLINE = 1 << 3;

/** Whether the node is responsible for the newline after it. */
const APPENDS_NEWLINE = 1 << 4;

/** Data associated with the child nodes of a ContentAreaElement. */
class NodeInfo {
	/** A bitmask (see flags above) */
	declare f: number;

	// The start of this node’s contents relative to the start of the parent.
	// Includes PREPENDS_NEWLINE and data-contentbefore in the offset.
	declare offset: number;

	/** The string length of this node’s contents. */
	declare length: number;

	/** The string length of the data-contentbefore virtual text. */
	declare beforeLength: number;

	/** The string length of the data-contentafter virtual text. */
	declare afterLength: number;

	constructor(offset: number) {
		this.f = 0;
		this.offset = offset;
		this.length = 0;
		this.beforeLength = 0;
		this.afterLength = 0;
	}
}

/** Each ContentAreaElement is associated with its own private cache. */
type NodeInfoCache = Map<Node, NodeInfo>;

/**
 * Should be called before calling any ContentAreaElement methods.
 *
 * This function ensures the cache is up to date.
 *
 * Dispatches "contentchange" events.
 *
 * @returns whether a change was detected
 */
function validate(
	_this: ContentAreaElement,
	records: MutationRecord[] = _this[_observer].takeRecords(),
	source: string | symbol | null = null,
): boolean {
	if (typeof _this !== "object" || _this[_cache] == null) {
		throw new TypeError("this is not a ContentAreaElement");
	} else if (!document.contains(_this)) {
		throw new Error(
			"ContentArea cannot be read before it is inserted into the DOM",
		);
	}

	if (source !== PreventDefaultSource) {
		// Whoever takes the records during a composition, all of them are kept,
		// so that preventDefault() can put everything back at the end of it.
		_this[_compositionBuffer]?.push(...records);
	}

	if (!invalidate(_this, records)) {
		return false;
	}

	const oldValue = _this[_value];
	const edit = diff(_this, oldValue, _this[_selectionRange].start);
	_this[_value] = edit.apply(oldValue);
	_this[_selectionRange] = getSelectionRange(_this);
	// Don't dispatch events during composition or preventDefault operations
	if (source !== PreventDefaultSource && !_this[_compositionBuffer]) {
		const ev = new ContentEvent("contentchange", {
			detail: {edit, source, mutations: records},
		});
		_this.dispatchEvent(ev);
		_this[_staleValue] = undefined;
		_this[_staleSelectionRange] = undefined;
	}
	return true;
}

function invalidate(
	_this: ContentAreaElement,
	records: MutationRecord[],
): boolean {
	const cache = _this[_cache];
	if (!cache.get(_this)) {
		// The root ContentAreaElement will not be deleted from the cache until the
		// element is removed from the DOM, so this is the first time the
		// ContentAreaElement is being validated.
		return true;
	}

	let invalid = false;
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		// We make sure all added and removed nodes and their children are deleted
		// from the cache in case of any weirdness where nodes have been moved.
		for (let j = 0; j < record.addedNodes.length; j++) {
			const addedNode = record.addedNodes[j];
			clear(addedNode, cache);
		}

		for (let j = 0; j < record.removedNodes.length; j++) {
			clear(record.removedNodes[j], cache);
		}

		let node = record.target;
		if (node === _this) {
			invalid = true;
			continue;
		} else if (!_this.contains(node)) {
			clear(node, cache);
			continue;
		}

		for (; node !== _this; node = node.parentNode!) {
			if (!cache.has(node)) {
				break;
			}

			const nodeInfo = cache.get(node);
			if (nodeInfo) {
				nodeInfo.f &= ~IS_VALID;
			}

			invalid = true;
		}
	}

	if (invalid) {
		const nodeInfo = cache.get(_this)!;
		nodeInfo.f &= ~IS_VALID;
	}

	return invalid;
}

/**
 * For a given parent node and node info cache, clear the info for the node and
 * all of its child nodes from the cache.
 */
function clear(parent: Node, cache: NodeInfoCache): void {
	const walker = document.createTreeWalker(
		parent,
		NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
	);

	for (
		let node: Node | null = parent; node !== null; node = walker.nextNode()
	) {
		cache.delete(node);
	}
}

const NEWLINE = "\n";

// THIS IS THE MOST COMPLICATED FUNCTION IN THE LIBRARY!
/**
 * This function both returns an edit which represents changes to the
 * ContentAreaElement, and populates the cache with info about nodes for future
 * reads.
 */
function diff(
	_this: ContentAreaElement,
	oldValue: string,
	oldSelectionStart: number,
): Edit {
	const walker = document.createTreeWalker(
		_this,
		NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
	);

	const cache = _this[_cache];
	const stack: Array<{nodeInfo: NodeInfo; oldIndexRelative: number}> = [];
	let nodeInfo: NodeInfo;
	let value = "";
	for (
		let node: Node = _this,
			descending = true,

			/** the current offset relative to the parent */
			offset = 0,

			/** the index into the old string */
			oldIndex = 0,

			/** the index into the old string of the parent */
			oldIndexRelative = 0,

			/** Whether or not the value being built currently ends with a newline */
			hasNewline = false;
		;
		node = walker.currentNode
	) {
		if (descending) {
			// PRE-ORDER LOGIC
			nodeInfo = cache.get(node)!;
			if (nodeInfo === undefined) {
				cache.set(node, (nodeInfo = new NodeInfo(0)));
				if (isBlocklikeElement(node)) {
					nodeInfo.f |= IS_BLOCKLIKE;
				}
			}

			if (offset && !hasNewline && nodeInfo.f & IS_BLOCKLIKE) {
				// Block-like elements prepend a newline when they appear after text or
				// inline elements.
				hasNewline = true;
				offset += NEWLINE.length;
				value += NEWLINE;
				if (nodeInfo.f & PREPENDS_NEWLINE) {
					oldIndex += NEWLINE.length;
				}

				nodeInfo.f |= PREPENDS_NEWLINE;
			} else {
				if (nodeInfo.f & PREPENDS_NEWLINE) {
					// deletion detected
					oldIndex += NEWLINE.length;
				}

				nodeInfo.f &= ~PREPENDS_NEWLINE;
			}

			if (nodeInfo.f & IS_OLD) {
				const expectedOffset = oldIndex - oldIndexRelative;
				const deleteLength = nodeInfo.offset - expectedOffset;
				if (deleteLength < 0) {
					throw new Error("cache offset error");
				} else if (deleteLength > 0) {
					// deletion detected
					oldIndex += deleteLength;
				}
			}

			nodeInfo.offset = offset;

			descending = false;
			if (nodeInfo.f & IS_VALID) {
				// The node and its children are unchanged, so we read from the length.
				if (nodeInfo.length) {
					value += oldValue.slice(oldIndex, oldIndex + nodeInfo.length);
					oldIndex += nodeInfo.length;
					offset += nodeInfo.length;
					hasNewline =
						oldValue.slice(Math.max(0, oldIndex - NEWLINE.length), oldIndex) ===
						NEWLINE;
				}
			} else if (node.nodeType === Node.TEXT_NODE) {
				const text = (node as Text).data;
				if (text.length) {
					value += text;
					offset += text.length;
					hasNewline = text.endsWith(NEWLINE);
				}

				if (nodeInfo.f & IS_OLD) {
					oldIndex += nodeInfo.length;
				}
			} else if (node.nodeName === "BR") {
				// BR always produces a newline; data-content* attributes are ignored.
				value += NEWLINE;
				offset += NEWLINE.length;
				hasNewline = true;
				if (nodeInfo.f & IS_OLD) {
					oldIndex += nodeInfo.length;
				}
			} else if (
				node !== _this && (node as Element).hasAttribute("data-content")
			) {
				const text = (node as Element).getAttribute("data-content") || "";
				if (text.length) {
					value += text;
					offset += text.length;
					hasNewline = text.endsWith(NEWLINE);
				}

				nodeInfo.beforeLength = 0;
				nodeInfo.afterLength = 0;
				if (nodeInfo.f & IS_OLD) {
					oldIndex += nodeInfo.length;
				}
			} else {
				const beforeText = node !== _this
					? (node as Element).getAttribute?.("data-contentbefore") || ""
					: "";
				descending = !!walker.firstChild();
				if (descending) {
					stack.push({nodeInfo, oldIndexRelative});
					oldIndexRelative = oldIndex;
					if (nodeInfo.f & IS_OLD) {
						oldIndex += nodeInfo.beforeLength;
					}
					nodeInfo.beforeLength = beforeText.length;
					offset = beforeText.length;
					if (beforeText.length) {
						value += beforeText;
						hasNewline = beforeText.endsWith(NEWLINE);
					}
				} else {
					if (beforeText.length) {
						value += beforeText;
						offset += beforeText.length;
						hasNewline = beforeText.endsWith(NEWLINE);
					}
					if (nodeInfo.f & IS_OLD) {
						oldIndex += nodeInfo.beforeLength;
					}
					nodeInfo.beforeLength = beforeText.length;
				}
			}
		} else {
			if (!stack.length) {
				// This should never happen.
				throw new Error("Stack is empty");
			}

			({nodeInfo, oldIndexRelative} = stack.pop()!);
			offset = nodeInfo.offset + offset;
		}

		if (!descending) {
			// POST-ORDER LOGIC
			if (!(nodeInfo.f & IS_VALID)) {
				// data-contentafter: add virtual text after children
				if (
					node !== _this &&
					node.nodeType === Node.ELEMENT_NODE &&
					node.nodeName !== "BR" &&
					!(node as Element).hasAttribute("data-content")
				) {
					const afterText =
						(node as Element).getAttribute("data-contentafter") || "";
					if (afterText.length) {
						value += afterText;
						offset += afterText.length;
						hasNewline = afterText.endsWith(NEWLINE);
					}
					if (nodeInfo.f & IS_OLD) {
						oldIndex += nodeInfo.afterLength;
					}
					nodeInfo.afterLength = afterText.length;
				}

				// Skip past the old appended newline in oldValue. Only needed
				// for elements whose children were re-walked, since leaf-like
				// nodes already include APPENDS_NEWLINE in nodeInfo.length.
				if (
					nodeInfo.f & APPENDS_NEWLINE &&
					node.nodeType === Node.ELEMENT_NODE &&
					!(node as Element).hasAttribute("data-content")
				) {
					oldIndex += NEWLINE.length;
				}

				if (!hasNewline && nodeInfo.f & IS_BLOCKLIKE) {
					value += NEWLINE;
					offset += NEWLINE.length;
					hasNewline = true;
					nodeInfo.f |= APPENDS_NEWLINE;
				} else {
					nodeInfo.f &= ~APPENDS_NEWLINE;
				}

				nodeInfo.length = offset - nodeInfo.offset;
				nodeInfo.f |= IS_VALID;
			}

			nodeInfo.f |= IS_OLD;

			descending = !!walker.nextSibling();
			if (!descending) {
				if (walker.currentNode === _this) {
					break;
				}

				walker.parentNode();
			}
		}

		if (oldIndex > oldValue.length) {
			// This should never happen.
			throw new Error("cache length error");
		}
	}

	const selectionStart = getSelectionRange(_this).start;
	// TODO: The cache knows which nodes changed (IS_VALID). In theory we could
	// narrow the diff to just the invalidated region using nodeInfo.offset
	// bounds, but PREPENDS/APPENDS_NEWLINE context sensitivity and multi-region
	// invalidation make this hard to get right in practice.
	return Edit.diff(
		oldValue,
		value,
		Math.min(oldSelectionStart, selectionStart),
	);
}

const BLOCKLIKE_DISPLAYS = new Set([
	"block",
	"flex",
	"grid",
	"flow-root",
	"list-item",
	"table",
	"table-row-group",
	"table-header-group",
	"table-footer-group",
	"table-row",
	"table-caption",
]);

function isBlocklikeElement(node: Node): node is Element {
	return (
		node.nodeType === Node.ELEMENT_NODE && BLOCKLIKE_DISPLAYS.has(
			// handle two-value display syntax like `display: block flex`
			getComputedStyle(node as Element).display.split(" ")[0],
		)
	);
}

/***********************/
/** * Selection Logic ***/
/***********************/
/**
 * Finds the string index of a node and offset pair provided by a browser API
 * like document.getSelection() for a given root and cache.
 */
function indexAt(
	_this: ContentAreaElement,
	node: Node | null,
	offset: number,
): number {
	const cache = _this[_cache];
	if (node == null || !_this.contains(node)) {
		return -1;
	}

	if (!cache.has(node)) {
		// If the node is not found in the cache but is contained in the root, then
		// it is the child of an element with a data-content attribute.
		offset = 0;
		while (!cache.has(node)) {
			node = node.parentNode!;
		}
	}

	let index: number;
	if (node.nodeType === Node.TEXT_NODE) {
		const nodeInfo = cache.get(node)!;
		index = offset + nodeInfo.offset;
		node = node.parentNode!;
	} else {
		if (offset <= 0) {
			index = 0;
		} else if (offset >= node.childNodes.length) {
			// Virtual suffix text (data-contentafter, APPENDS_NEWLINE) has no DOM
			// positions, so this maps to the end of real children, not the end
			// of the suffix. Indices inside virtual text are lossy through DOM
			// selection APIs by design.
			const nodeInfo = cache.get(node)!;
			index = nodeInfo.length - nodeInfo.afterLength;
			if (nodeInfo.f & APPENDS_NEWLINE) {
				index -= NEWLINE.length;
			}
		} else {
			let child: Node | null = node.childNodes[offset];
			while (child !== null && !cache.has(child)) {
				child = child.previousSibling;
			}

			if (child === null) {
				index = 0;
			} else {
				node = child;
				const nodeInfo = cache.get(node)!;
				index = nodeInfo.f & PREPENDS_NEWLINE ? -NEWLINE.length : 0;
			}
		}
	}

	for (; node !== _this; node = node.parentNode!) {
		const nodeInfo = cache.get(node)!;
		index += nodeInfo.offset;
	}

	return index;
}

/**
 * Finds the node and offset pair to use with browser APIs like
 * selection.collapse() from a given string index.
 */
function nodeOffsetAt(
	_this: ContentAreaElement,
	index: number,
): [Node | null, number] {
	if (index < 0) {
		return [null, 0];
	}

	const [node, offset] = findNodeOffset(_this, index);
	if (node && node.nodeName === "BR") {
		// Some browsers seem to have trouble when calling `selection.collapse()`
		// with a BR element, so we try to avoid returning them from this function.
		return nodeOffsetFromChild(node);
	}

	return [node, offset];
}

function findNodeOffset(
	_this: ContentAreaElement,
	index: number,
): [Node | null, number] {
	const cache = _this[_cache];
	const walker = document.createTreeWalker(
		_this,
		NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
	);

	for (let node: Node | null = _this; node !== null;) {
		const nodeInfo = cache.get(node);
		if (nodeInfo == null) {
			return nodeOffsetFromChild(node, index > 0);
		}

		if (nodeInfo.f & PREPENDS_NEWLINE) {
			index -= 1;
		}

		if (index === nodeInfo.length && node.nodeType === Node.TEXT_NODE) {
			return [node, (node as Text).data.length];
		} else if (index >= nodeInfo.length) {
			index -= nodeInfo.length;
			const nextSibling = walker.nextSibling();
			if (nextSibling === null) {
				// This branch seems necessary mainly when working with data-content
				// nodes.
				if (node === _this) {
					return [node, getNodeLength(node)];
				}

				return nodeOffsetFromChild(walker.currentNode, true);
			}

			node = nextSibling;
		} else {
			if (node.nodeType === Node.ELEMENT_NODE) {
				if ((node as Element).hasAttribute("data-content")) {
					return nodeOffsetFromChild(node, index > 0);
				}

				const ni = cache.get(node)!;
				if (ni.beforeLength > 0) {
					if (index < ni.beforeLength) {
						// Virtual prefix text has no DOM positions, so indices
						// inside it collapse to the start of the element.
						return [node, 0];
					}
					index -= ni.beforeLength;
				}
			}

			const firstChild = walker.firstChild();
			if (firstChild === null) {
				const offset = node.nodeType === Node.TEXT_NODE
					? index
					: Math.min(index > 0 ? 1 : 0, getNodeLength(node));
				return [node, offset];
			} else {
				node = firstChild;
			}
		}
	}

	const node = walker.currentNode;
	return [node, getNodeLength(node)];
}

function getNodeLength(node: Node): number {
	if (node.nodeType === Node.TEXT_NODE) {
		return (node as Text).data.length;
	}

	return node.childNodes.length;
}

function nodeOffsetFromChild(node: Node, after = false): [Node | null, number] {
	const parentNode = node.parentNode;
	if (parentNode === null) {
		return [null, 0];
	}

	let offset = Array.from(parentNode.childNodes).indexOf(node as ChildNode);
	if (after) {
		offset++;
	}

	return [parentNode, offset];
}

export interface SelectionRange {
	start: number;
	end: number;
	direction: SelectionDirection;
}

export type SelectionDirection = "forward" | "backward" | "none";

function getSelectionRange(_this: ContentAreaElement): SelectionRange {
	const selection = document.getSelection();
	if (!selection) {
		return {start: 0, end: 0, direction: "none"};
	}

	const {focusNode, focusOffset, anchorNode, anchorOffset, isCollapsed} =
		selection;
	const focus = Math.max(0, indexAt(_this, focusNode, focusOffset));
	const anchor = isCollapsed
		? focus
		: Math.max(0, indexAt(_this, anchorNode, anchorOffset));
	return {
		start: Math.min(focus, anchor),
		end: Math.max(focus, anchor),
		direction: focus < anchor
			? "backward"
			: focus > anchor ? "forward" : "none",
	};
}

function setSelectionRange(_this: ContentAreaElement, {
	start,
	end,
	direction,
}: SelectionRange): void {
	const selection = document.getSelection();
	if (!selection) {
		return;
	}

	start = Math.max(0, start || 0);
	end = Math.max(0, end || 0);
	if (end < start) {
		start = end;
	}

	// Focus is the side of the selection where the pointer is released.
	const [focus, anchor] = direction === "backward"
		? [start, end]
		: [end, start];

	if (focus === anchor) {
		const [node, offset] = editableNodeOffsetAt(_this, focus);
		selection.collapse(node, offset);
	} else {
		const [anchorNode, anchorOffset] = editableNodeOffsetAt(_this, anchor);
		const [focusNode, focusOffset] = editableNodeOffsetAt(_this, focus);
		if (anchorNode === null && focusNode === null) {
			selection.collapse(null);
		} else if (anchorNode === null) {
			selection.collapse(focusNode, focusOffset);
		} else if (focusNode === null) {
			selection.collapse(anchorNode, anchorOffset);
		} else {
			// NOTE: This method is not implemented in IE.
			selection.setBaseAndExtent(
				anchorNode,
				anchorOffset,
				focusNode,
				focusOffset,
			);
		}
	}
	_this[_selectionRange] = getSelectionRange(_this);
	_this[_staleSelectionRange] = undefined;
}

function editableNodeOffsetAt(
	_this: ContentAreaElement,
	index: number,
): [Node | null, number] {
	let [node, offset] = nodeOffsetAt(_this, index);
	while (node === _this && index > 0 && !_this.isContentEditable) {
		index--;
		[node, offset] = nodeOffsetAt(_this, index);
	}

	return [node, offset];
}
