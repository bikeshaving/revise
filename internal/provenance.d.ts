import type { Checkpoint } from "./codec.js";
import type { StateMessage } from "./message.js";
export type { Checkpoint };
declare const _count: unique symbol;
declare const _time: unique symbol;
declare const _pending: unique symbol;
declare const _last: unique symbol;
declare const _advance: unique symbol;
/** A new pair of keys for signing checkpoints. */
export declare function generateCheckpointKeys(): Promise<CryptoKeyPair>;
/**
 * Whether a checkpoint's signature is good. Says nothing of whether its key
 * is one to trust, or of whether it matches any history.
 */
export declare function verifySignature(checkpoint: Checkpoint): Promise<boolean>;
/**
 * The hashes of a document's history, message by message, from which to
 * make checkpoints or check them. Add the messages in the order the history
 * keeps them.
 */
export declare class HistoryChain {
    readonly document: string;
    [_count]: number;
    /** The time of the last checkpoint. */
    [_time]: number;
    [_pending]: Uint8Array[];
    [_last]: Promise<Uint8Array>;
    /**
     * Given a checkpoint, the chain carries on from there, without the messages
     * it covers. It has to be one to trust, such as the keeper's own latest.
     */
    constructor(document: string, from?: Checkpoint);
    /** How many messages the history has. */
    get count(): number;
    /** Adds messages to the end of the history. */
    add(messages: StateMessage | Iterable<StateMessage>): void;
    /**
     * Signs the history as it stands, at the given time by the server's
     * clock. Messages added while this runs belong to the next checkpoint.
     *
     * The times of a history never go back. If the clock has, the checkpoint
     * has the time of the one before it, until the clock catches up.
     */
    checkpoint(time: number, keys: CryptoKeyPair): Promise<Checkpoint>;
    /**
     * Throws unless the checkpoint is signed, and covers exactly the history
     * added so far.
     */
    verify(checkpoint: Checkpoint): Promise<void>;
    /** Hashes what has been added since the last call. */
    [_advance](): Promise<Uint8Array>;
}
export interface VerifiedHistory {
    messages: StateMessage[];
    /** The checkpoints, each checked against the messages before it. */
    checkpoints: Checkpoint[];
    /** How many messages, from the start, the checkpoints cover. */
    covered: number;
    /** The chain, to carry on from the end of the history. */
    chain: HistoryChain | undefined;
}
/**
 * Reads a history kept as a stream of the binary format, with checkpoints,
 * and checks every checkpoint against the messages before it. Throws if any
 * does not match, or if the stream is not valid. Which keys to trust is up
 * to the caller: each checkpoint says which key signed it.
 */
export declare function verifyHistory(bytes: Uint8Array): Promise<VerifiedHistory>;
