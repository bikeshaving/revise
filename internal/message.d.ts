/**
 * Identifies an edit. Edits are ordered by clock, then by site. The clock is
 * a Lamport clock: an edit's clock is greater than that of every edit its
 * author had seen.
 */
export type EditId = [clock: number, site: string];
/** What one copy sends another for each edit. Safe to pass through JSON. */
export interface StateMessage {
    id: EditId;
    /**
     * The latest edits the author had seen when making this one. Everything
     * those edits had seen is implied, so this is usually a single id.
     */
    parents: EditId[];
    /** The parts of an Edit against the author's document at the time. */
    edit?: Array<string | number>;
    /**
     * For a revert, which has no `edit`: the edits it reverts. Reverting an edit
     * takes back its effect where its characters are now: what it inserted is
     * hidden, and what it deleted comes back, unless another edit deleted it
     * too. Reverting a revert redoes the edits it had reverted.
     */
    revert?: EditId[];
    /**
     * When the edit was made, in milliseconds since 1970, as its sender says,
     * for a history of who did what when. Copies pass it on, but neither
     * check it nor keep it: the messages of a snapshot have none.
     */
    time?: number;
    /** Who made the edit, such as a user's id, as its sender says. As `time`. */
    author?: string;
    /**
     * How the edit came about, such as "type" or "paste", as its sender says:
     * the `source` given to `applyEdit`. As `time`.
     */
    source?: string;
}
/**
 * Where someone's caret or selection is, for the other copies to show. Safe to
 * pass through JSON. It is about now, so it is not part of the document or of
 * its history, and only the latest from each copy matters.
 */
export interface StatePresence {
    /** The copy whose selection it is. */
    id: string;
    /** Greater than that of every earlier presence from the same copy. */
    seq: number;
    /**
     * The latest edits the copy had seen, as for a message: the document which
     * the selection's indexes are for.
     */
    parents: EditId[];
    /** Null once the copy has no selection to show, or has left. */
    selection: {
        start: number;
        end: number;
        direction: "forward" | "backward" | "none";
    } | null;
    /** Whose selection it is, such as a user's id, as its sender says. */
    author?: string;
}
/**
 * For each site, the highest clock of the edits from that site which a
 * copy has integrated. A copy integrates each site's edits in order, so
 * this says exactly which edits it has. Safe to pass through JSON.
 */
export type StateVersion = Record<string, number>;
/**
 * Thrown for a message which a copy has trimmed too much of its log to take:
 * its author had not seen all of what was discarded, or it reverts some of it.
 * The copy has to start again from a snapshot which still has those edits.
 * Also thrown by `since()`, for a version which lacks what was discarded.
 */
export declare class TrimmedError extends Error {
    constructor([clock, site,]: EditId, problem?: string);
}
/** The clock which a version has for a site, or 0. Any string can be a site. */
export declare function clockIn(version: StateVersion, site: string): number;
export declare function compareIds(a: EditId, b: EditId): number;
/**
 * Throws unless the message's clock is one more than the highest clock of
 * its parents, or 1 if it has none, as every copy makes them. Without this,
 * a copy could send a clock near the largest safe integer, and every copy
 * which took it would run out of clocks.
 */
export declare function checkClock({ id: [clock], parents }: StateMessage): void;
/**
 * Throws unless a message has the shape of one which a copy could have made.
 * Whether it fits the document depends on the edits before it.
 */
export declare function checkMessage(message: StateMessage): void;
/** Throws unless a presence is one which a copy could have made. */
export declare function checkPresence(presence: StatePresence): void;
