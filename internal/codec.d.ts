import type { EditId, StateMessage, StatePresence } from "./message.js";
/** The version byte which starts every stream. */
export declare const FORMAT_VERSION = 1;
/** Thrown for bytes which are not a valid stream. */
export declare class FormatError extends Error {
    constructor(message: string);
}
declare const _context: unique symbol;
declare const _started: unique symbol;
declare const _pending: unique symbol;
declare const _failed: unique symbol;
declare const _count: unique symbol;
declare const _onCheckpoint: unique symbol;
declare const _onPresence: unique symbol;
/**
 * A server's word for what a history held at a time: the first `count`
 * messages, which hash to `hash`, signed with `key`. See provenance.ts,
 * which makes and checks them.
 */
export interface Checkpoint {
    /** Which history: its document's id. */
    document: string;
    /** How many messages, from the start of the history, it covers. */
    count: number;
    /** When, by the server's clock, in milliseconds since 1970. */
    time: number;
    /** The hash of the history so far. */
    hash: Uint8Array;
    /** The public key which signed it. */
    key: Uint8Array;
    signature: Uint8Array;
}
/** What a stream has said about one copy. */
interface Copy {
    index: number;
    /** The clock of the copy's last message, or 0. */
    clock: number;
    /** The highest clock of the copy's edits which the stream has named. */
    named: number;
    /** After the copy's last edit, the caret and the document's length. */
    caret: number | undefined;
    length: number | undefined;
    author: string | undefined;
    source: string | undefined;
}
/** What a stream has said so far, which predicts what comes next. */
declare class Context {
    copies: Map<string, Copy>;
    names: string[];
    previous: string | undefined;
    time: number | undefined;
    constructor();
    add(site: string): Copy;
    /** Forgets the copies named after the first `count`. */
    truncate(count: number): void;
    name([clock, site]: EditId): void;
    /** Takes in a message, once it is encoded or decoded whole. */
    record(message: StateMessage): void;
    /** Copies what can change, to put back if encoding fails. */
    save(): () => void;
}
/**
 * Encodes messages as one stream, a call at a time: the bytes of each call
 * follow those of the calls before. Use one encoder for each stream, such as
 * a connection or a file, and a new one for a new stream.
 */
export declare class MessageEncoder {
    [_context]: Context;
    [_started]: boolean;
    constructor();
    /**
     * The bytes a file starts with, such as `essay.md.edits`: a signature which
     * tells what it is, and the version. Call it before anything else, and only
     * for a file. Throws if the stream has started.
     */
    encodeHeader(): Uint8Array;
    /**
     * The bytes for the given messages, which follow those of the calls before.
     * If a message cannot be encoded, this throws, and the stream stays as it
     * was before the call.
     */
    encode(messages: StateMessage | Iterable<StateMessage>): Uint8Array;
    /**
     * The bytes for a checkpoint, which follow those of the calls before. It
     * belongs after the messages it covers.
     */
    encodeCheckpoint(checkpoint: Checkpoint): Uint8Array;
    /**
     * The bytes for a presence, which follow those of the calls before. For a
     * connection, not for a history to keep.
     */
    encodePresence(presence: StatePresence): Uint8Array;
}
export interface MessageDecoderOptions {
    /**
     * Called with each checkpoint in the stream, and how many messages the
     * decoder had read before it.
     */
    onCheckpoint?: (checkpoint: Checkpoint, messages: number) => void;
    /**
     * Called with each presence in the stream, before `decode` returns the
     * messages around it: `receivePresence()` waits for those it needs.
     */
    onPresence?: (presence: StatePresence) => void;
}
/**
 * Decodes a stream, in pieces of any size: an item split between pieces is
 * kept until the rest arrives. Use one decoder for each stream. The stream
 * may be from a file, with the signature a file starts with.
 */
export declare class MessageDecoder {
    [_context]: Context;
    [_started]: boolean;
    [_pending]: Uint8Array;
    [_failed]: boolean;
    [_count]: number;
    [_onCheckpoint]: MessageDecoderOptions["onCheckpoint"];
    [_onPresence]: MessageDecoderOptions["onPresence"];
    constructor(options?: MessageDecoderOptions);
    /** How many bytes the decoder holds of an item it has not finished. */
    get buffered(): number;
    /**
     * The messages which the given bytes complete. Throws a FormatError for
     * bytes which are not a valid stream, after which the decoder cannot go on.
     */
    decode(bytes: Uint8Array): StateMessage[];
}
/** Encodes messages as a stream of their own. */
export declare function encodeMessages(messages: StateMessage | Iterable<StateMessage>): Uint8Array;
/** Decodes a whole stream. */
export declare function decodeMessages(bytes: Uint8Array): StateMessage[];
export {};
