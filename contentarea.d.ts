import { Edit } from "./edit.js";
declare const _cache: unique symbol;
declare const _observer: unique symbol;
declare const _onselectionchange: unique symbol;
declare const _value: unique symbol;
declare const _selectionRange: unique symbol;
declare const _staleValue: unique symbol;
declare const _staleSelectionRange: unique symbol;
declare const _compositionBuffer: unique symbol;
declare const _compositionStartValue: unique symbol;
declare const _compositionSelectionRange: unique symbol;
export declare class ContentAreaElement extends HTMLElement {
    [_cache]: NodeInfoCache;
    [_observer]: MutationObserver;
    [_onselectionchange]: () => void;
    [_value]: string;
    [_selectionRange]: SelectionRange;
    [_staleValue]: string | undefined;
    [_staleSelectionRange]: SelectionRange | undefined;
    [_compositionBuffer]: MutationRecord[] | undefined;
    [_compositionStartValue]: string | undefined;
    [_compositionSelectionRange]: SelectionRange | undefined;
    constructor();
    get value(): string;
    /**
     * Whether the user is composing text with an IME. Until they are
     * done there is no contentchange event for it, and changing the DOM or the
     * selection would cut the composition short.
     */
    get composing(): boolean;
    get selectionStart(): number;
    set selectionStart(start: number);
    get selectionEnd(): number;
    set selectionEnd(end: number);
    get selectionDirection(): SelectionDirection;
    set selectionDirection(direction: SelectionDirection);
    connectedCallback(): void;
    disconnectedCallback(): void;
    getSelectionRange(): SelectionRange;
    setSelectionRange(start: number, end: number, direction?: SelectionDirection): void;
    indexAt(node: Node | null, offset: number): number;
    nodeOffsetAt(index: number): [Node | null, number];
    source(source: string | symbol | null): boolean;
}
export interface ContentEventDetail {
    edit: Edit;
    source: string | symbol | null;
    mutations: MutationRecord[];
}
export interface ContentEventInit extends CustomEventInit<ContentEventDetail> {
}
export declare class ContentEvent extends CustomEvent<ContentEventDetail> {
    constructor(typeArg: string, eventInit: ContentEventInit);
    preventDefault(): void;
}
/** Data associated with the child nodes of a ContentAreaElement. */
declare class NodeInfo {
    /** A bitmask (see flags above) */
    f: number;
    offset: number;
    /** The string length of this node’s contents. */
    length: number;
    /** The string length of the data-contentbefore virtual text. */
    beforeLength: number;
    /** The string length of the data-contentafter virtual text. */
    afterLength: number;
    constructor(offset: number);
}
/** Each ContentAreaElement is associated with its own private cache. */
type NodeInfoCache = Map<Node, NodeInfo>;
export interface SelectionRange {
    start: number;
    end: number;
    direction: SelectionDirection;
}
export type SelectionDirection = "forward" | "backward" | "none";
export {};
