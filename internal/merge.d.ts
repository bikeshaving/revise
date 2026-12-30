import { Edit } from "../edit.js";
import type { EditId, StateMessage, StatePresence, StateVersion } from "./message.js";
/**
 * The state of a copy, from which a new copy can start without the
 * edits before it. Safe to pass through JSON.
 */
export interface StateSnapshot {
    /**
     * The document with exactly the edits in `trimmed`. Every copy which
     * has trimmed to the same version has the same base.
     */
    base: string;
    /** The edits which `base` holds, as a version. */
    trimmed: StateVersion;
    /** The latest of those edits: the ones which none of the others had seen. */
    heads: EditId[];
    /**
     * Every other edit, as the message which carried it, in the order of
     * their ids, which puts each after its parents.
     */
    messages: StateMessage[];
}
/** For each site, the highest clock from that site which an edit had seen. */
export interface Seen {
    get(site: string): number | undefined;
    [Symbol.iterator](): Iterator<[string, number]>;
}
/**
 * An edit in the log. It is also what the edit had seen: what is in `base`,
 * and the edits from its own copy up to its own clock. Consecutive edits from
 * one copy, which have seen nothing new in between, share their base.
 */
export declare class Entry implements Seen {
    readonly id: EditId;
    /**
     * The latest edits the author had seen, or null for the usual case: the
     * previous edit from the same copy alone.
     */
    readonly parents: EditId[] | null;
    /**
     * The parts of the edit, against its author's document; null for a
     * revert. Parts, not an Edit, to keep the entry small.
     */
    edit: Array<string | number> | null;
    /** For a revert, the edits it reverts. */
    reverts: Entry[] | null;
    /** The reverts of this edit. It is active unless one of them is. */
    revertedBy: Entry[] | null;
    /** What the edit had seen from every copy other than its own. */
    readonly base: Map<string, number>;
    /**
     * The change this edit made to this copy's document when it was
     * integrated. Undoing these, latest first, rewinds the document.
     */
    applied: Array<string | number>;
    /** Whether the union string still records which characters are this edit's. */
    live: boolean;
    /** The length of its author's document after it, if it is known. */
    length: number | undefined;
    constructor(id: EditId, parents: EditId[] | null, edit: Array<string | number> | null, base: Map<string, number>);
    get(site: string): number | undefined;
    [Symbol.iterator](): Iterator<[string, number]>;
}
/**
 * A run of characters in the union string: the document, along with deleted
 * characters which an edit still to come might have been able to see.
 */
export interface Segment {
    text: string;
    /** The edit which inserted the run, if it is live. */
    ins: Entry | null;
    /** The live edits which deleted the run. With none, it is in the document. */
    dels: Entry[] | null;
    /**
     * Deleted by an edit which is no longer live, so that no edit still to
     * come can see it. The text is dropped, and the segment only marks where
     * it was.
     */
    dead: boolean;
    /**
     * What its insertion was typed between: the end of the run on its left and
     * the start of the run on its right, among the characters its author knew
     * of. Null once the insertion is no longer live.
     */
    left: Edge | null;
    right: Edge | null;
    /** The run's own edges, once something has been typed at them. */
    start: Edge | null;
    end: Edge | null;
}
/**
 * One side of a run, as something to be the same as. It stays with the
 * character it is an edge of when the run is split.
 */
export type Edge = object;
/** What this copy knows about another site, from the edits it has sent. */
export interface Peer {
    /** What the latest edit from the site had seen. */
    seen: Seen;
    /** The number of edits in the log which that edit had not seen. */
    unseen: number;
    /**
     * While the site is no further behind than this, the edits it has not
     * seen stay live.
     */
    limit: number;
}
/**
 * Edits kept live for reverts to come. Undo works backward through the log an
 * edit at a time, so once a revert has had to rebuild the union string, the
 * edits around its targets stay live for the next ones. Each time that is not
 * enough, twice as many are kept, so that a long run of undos rebuilds only a
 * few times.
 */
export interface Hold {
    /** How many edits to keep on either side of a revert's targets. */
    size: number;
    entries: Set<Entry>;
    /** How many edits have come since one last served a revert. */
    idle: number;
}
/** A place in the union string, between two segments. */
interface Cursor {
    index: number;
    /** The length of the document before it. */
    length: number;
}
/**
 * A run of edits from the start of the log, as bytes. Typing takes about two
 * bytes an edit this way, and a few hundred as entries.
 *
 * A block ends at a checkpoint, as trim() does: every edit after it has seen
 * every edit in it. No edit in it is live, and none is reverted by an edit
 * after it, so until something reaches back for it, nothing needs it. Then the
 * latest blocks are unpacked, as many as it takes.
 */
export interface Block {
    /** How many edits it holds. */
    count: number;
    /** The edits, as a stream of messages in the order of their ids. */
    messages: Uint8Array;
    /**
     * Which of the edits, in the order they were integrated, made what change
     * to this copy's document. Null if they came in the order of their ids.
     */
    order: Uint32Array | null;
    /**
     * What the edits changed in this copy's document, in the order they were
     * integrated, as a stream of messages. Null if that is what they say.
     */
    applied: Uint8Array | null;
    /** The log's `floor` and `floorHeads` from before the block. */
    floor: Map<string, number>;
    floorHeads: EditId[];
}
/**
 * A copy's log of edits, and the union string for the end of it, as plain
 * data. An EditableState holds one, and the functions here work on it.
 *
 * The document is what you get by replaying the log in the order of its ids
 * over a union string, which keeps deleted characters so that concurrent
 * insertions can be ordered against them. Each edit is lifted onto the union
 * string according to what its author had seen.
 *
 * The log keeps the union string for its end, but only as much of it as an
 * edit still to come could need: the recent edits which some other copy has
 * not yet been seen to have seen stay live, with their characters marked,
 * and the rest are folded into plain text. A new edit is lifted straight
 * onto it wherever its id falls among the live edits.
 *
 * Folding is a guess about the edits still to come: a copy which has fallen
 * far behind, or which has never been heard from, does not hold it back.
 * When an edit arrives which had not seen a folded edit, the log rewinds the
 * document to the latest point which every later edit has seen, and replays
 * the edits after it. Reverting a folded edit does the same on the side.
 */
export interface Log {
    /** The id of the copy which holds the log. */
    id: string;
    /** The document, or null until it is next read from the union string. */
    value: string | null;
    /** The length of the document. */
    length: number;
    clock: number;
    /** The start of the log, packed: the edits before every one in `entries`. */
    packed: Block[];
    /** How many entries there can be before some are packed. */
    packAt: number;
    /** The edits which are not packed, in the order of their ids. */
    entries: Entry[];
    /** The same edits in the order they were integrated. */
    order: Entry[];
    /** The same edits from each copy, in the order of their ids. */
    sites: Map<string, Entry[]>;
    heads: Map<string, EditId>;
    waiting: StateMessage[];
    version: Map<string, number>;
    /** For each copy, what the latest edit integrated from it had seen. */
    latest: Map<string, Seen>;
    /** For each copy, the highest clock of its edits which were trimmed. */
    trimmed: Map<string, number>;
    /** The trimmed edits which no other trimmed edit had seen. */
    trimmedHeads: EditId[];
    /**
     * For each copy, the highest clock of its edits which come before
     * `entries`, whether trimmed or packed. Every entry has seen them all.
     */
    floor: Map<string, number>;
    /** The edits before `entries` which no other edit before them had seen. */
    floorHeads: EditId[];
    /** The union string for the end of the log. */
    segments: Segment[];
    /** The edits whose characters are marked in the union string. */
    live: Entry[];
    /** For each copy, the highest clock of its edits which are not live. */
    folded: Map<string, number>;
    peers: Map<string, Peer>;
    /** The copies which have left for good, which trimming does not wait for. */
    forgotten: Set<string>;
    /** The edits kept live for reverts to come, if there have been any. */
    hold: Hold | null;
}
/** A log with no edits, for a copy with the given id. */
export declare function createLog(id: string, value?: string): Log;
/** A log for a new copy, from another copy's snapshot. */
export declare function joinLog(id: string, snapshot: StateSnapshot): Log;
/** The document. */
export declare function readValue(log: Log): string;
/** Adds an edit made on this copy, as written, and returns its message. */
export declare function addEdit(log: Log, edit: Edit): StateMessage;
/**
 * Takes a message from another copy, and any waiting messages which it lets
 * in. Returns the change to the document, or null if there was none: the
 * message was a duplicate, or it is waiting for an edit it depends on.
 *
 * `onStep` is called with each message which goes in, in order, and the change
 * it makes. If one of them cannot go in, the rest still do, and then this
 * throws.
 */
export declare function receiveMessage(log: Log, message: StateMessage, onStep?: (message: StateMessage, change: Edit) => void): Edit | null;
/** Which of two errors to throw: the first, but a TrimmedError before others. */
export declare function worse(a: unknown, b: unknown): unknown;
/** Whether the edit with the given id is in the log, or was trimmed from it. */
export declare function hasEdit(log: Log, id: EditId): boolean;
/** The number of edits in the log. */
export declare function countEdits(log: Log): number;
/**
 * The document as a base and the messages since. Each part is plain data,
 * which stores as rows: a base for each version trimmed to, and a message
 * for each edit.
 */
export declare function snapshotLog(log: Log): StateSnapshot;
/** The messages for the edits in the log which a version lacks. */
export declare function messagesSince(log: Log, version: StateVersion): StateMessage[];
/**
 * Discards the start of the log, which no message still to come can be
 * concurrent with, and nothing at or after `keep`. See EditableState.trim().
 * Returns the number of edits discarded.
 */
export declare function trimLog(log: Log, versions: Record<string, StateVersion>, keep?: EditId): number;
/**
 * Where a selection in another copy's document is in this one, or undefined if
 * this copy has yet to receive some edit which that one had seen.
 */
export declare function placeSelection(log: Log, { id, parents, selection, }: StatePresence): StatePresence["selection"] | undefined;
declare const _log: unique symbol;
declare const _cursor: unique symbol;
declare const _add: unique symbol;
declare const _seen: unique symbol;
/** A run of text from one or both of the versions which a review compares. */
export interface ReviewSpan {
    text: string;
    /**
     * Where it starts in the text of the runs put together, leaving out those
     * which are gone. A run which is gone has the place where it would be.
     */
    start: number;
    /**
     * Whether the text is only in the later version, only in the earlier one,
     * or, if null, in both. If "gone", it is in neither: it was typed after the
     * one and taken out before the other.
     */
    change: "insert" | "delete" | "gone" | null;
    /** The edit which first typed the text, or null if the document began with it. */
    id: EditId | null;
    /**
     * The edits which made the change: to reject it, give them to `revert()`.
     * An edit may have changed other spans too, such as one which replaced a
     * word. Empty if nothing changed. For text which is gone, the edit which
     * typed it and those which took it out.
     */
    by: EditId[];
}
/**
 * The whole history of a document, replayed: any version of its text, and what
 * changed between any two, by whom. It is as of when it was made, plus what it
 * has received since, and takes a few hundred bytes for each edit, so let go of
 * it when done.
 *
 * Versions are as from `EditableState.version`. To look at the history edit by
 * edit, make one from each of the `messages` in turn.
 */
export declare class Review {
    /**
     * Every edit, in an order in which each comes after all it had seen. One
     * which is received late can go between others.
     */
    messages: StateMessage[];
    [_log]: Log;
    [_cursor]: Cursor;
    constructor(log: Log);
    /** The latest version it has: that of the state, if nothing is missing. */
    get version(): StateVersion;
    /**
     * Takes in an edit made since, to keep a page up to date without replaying
     * the history: any message which the state sends or receives. As for a
     * state, they can come in any order and more than once, and one which
     * depends on an edit still to come waits for it.
     */
    receive(message: StateMessage): void;
    /** The text as of a version. */
    read(version: StateVersion): string;
    /**
     * The text of two versions as one, in runs which say what changed from the
     * first to the second. From the start of the history to the end, if not
     * given: then the runs which are not deleted are the text now, each with
     * the edit which typed it.
     *
     * Text which came and went in between is left out, unless `gone` is set. To
     * reject only the last of the edits in one place would bring it back, so an
     * app which rejects several edits as one change needs to know of it.
     */
    compare(from?: StateVersion, to?: StateVersion, { gone }?: {
        gone?: boolean;
    }): ReviewSpan[];
    [_add](message: StateMessage): void;
    [_seen](version: StateVersion): Seen;
}
/** Stops waiting for a copy which has left for good. */
export declare function forgetCopy(log: Log, id: string): void;
/**
 * Reverts the given edits: takes back their effect where their characters
 * are now, leaving every other edit in place. What they inserted is
 * hidden, and what they deleted comes back where it was, unless another
 * edit deleted it too. Any edit can be reverted, this copy's own or
 * another's. To redo, revert the revert.
 *
 * Returns the message, and the change to the value, or null if there was
 * nothing left to take back.
 *
 * `change`, if given, is what the revert changes in the document, known
 * some other way, such as from an undo history with nothing else since.
 * It saves rebuilding the union string to work it out. It must be right.
 */
export declare function revertEdits(log: Log, ids: EditId[], change?: Edit): {
    message: StateMessage;
    edit: Edit;
} | null;
/**
 * The change which reverting the given edits would make, without making
 * it, or null if there is nothing left of them to take back.
 */
export declare function reverting(log: Log, ids: EditId[]): Edit | null;
export {};
