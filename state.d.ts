import type { SelectionRange } from "./contentarea.js";
import { Edit } from "./edit.js";
import { EditHistory, HistoryGroup } from "./internal/history.js";
import { Keyer } from "./internal/keyer.js";
import { Review } from "./internal/merge.js";
import type { Log, ReviewSpan, StateSnapshot } from "./internal/merge.js";
import { TrimmedError } from "./internal/message.js";
import type { EditId, StateMessage, StatePresence, StateVersion } from "./internal/message.js";
declare const _log: unique symbol;
declare const _history: unique symbol;
declare const _keyer: unique symbol;
declare const _selection: unique symbol;
declare const _source: unique symbol;
declare const _send: unique symbol;
declare const _foreign: unique symbol;
declare const _generation: unique symbol;
declare const _canRevertCache: unique symbol;
declare const _canRevert: unique symbol;
declare const _step: unique symbol;
declare const _revert: unique symbol;
declare const _hint: unique symbol;
declare const _author: unique symbol;
declare const _share: unique symbol;
declare const _shown: unique symbol;
declare const _seq: unique symbol;
declare const _peers: unique symbol;
declare const _held: unique symbol;
declare const _early: unique symbol;
declare const _announce: unique symbol;
declare const _place: unique symbol;
declare const _follow: unique symbol;
declare const _movePeers: unique symbol;
declare const _followRemote: unique symbol;
export type { SelectionRange };
export type { EditId, StateMessage, StatePresence, StateSnapshot, StateVersion };
export { Keyer, TrimmedError };
export type { EditHistory, HistoryGroup };
export type { Review, ReviewSpan };
export declare function selectionRangeFromEdit(edit: Edit): SelectionRange | undefined;
/**
 * Moves a selection through an edit which someone else made. Text inserted
 * at either end of a range stays outside it, and text inserted at a caret
 * goes after the caret.
 */
export declare function mapSelection(selection: SelectionRange, edit: Edit): SelectionRange;
/** Another copy of the document, whose selection it has shared. */
export interface Peer {
    /** The copy's id. */
    id: string;
    /** Whose selection it is, if the copy says. */
    author?: string;
    /** Where the selection is, in this copy's document. */
    selection: SelectionRange;
}
/** What is known of another copy's selection. */
interface PeerState {
    seq: number;
    author: string | undefined;
    /** Null if it has none to show, or has left. */
    selection: SelectionRange | null;
}
export interface EditableStateOptions {
    value?: string;
    /**
     * A name for this copy of the document which no other copy uses, for
     * ordering its edits among everyone else's. Generated if not given, but
     * a server which hands out ids is safer from collisions.
     */
    id?: string;
    /** Called with the message for each local edit, to send to other copies. */
    send?: (message: StateMessage) => void;
    /**
     * Called when this copy's selection moves in a way the others could not
     * tell from its edits, to send to their `receivePresence()`. Typing moves
     * the caret for everyone without it.
     */
    share?: (presence: StatePresence) => void;
    /**
     * Who is editing, such as a user's id, given as `author` on each message
     * and presence.
     */
    author?: string;
    /**
     * The most steps of undo to keep, if not all of them. An edit which undo
     * could still take back cannot be trimmed from the log, here or in any
     * other copy, so without a limit the log of a document with undo keeps
     * growing. Change it later as `history.limit`.
     */
    undoLimit?: number;
    /**
     * A clock in milliseconds, such as `Date.now`, which stamps each message
     * with the `time` it was made. Off unless given: the timing of keystrokes
     * says a good deal about who is typing, which is the point of keeping it
     * as evidence of how a document was written, but is not for every app.
     */
    now?: () => number;
    /**
     * Joins a document already being edited, from another copy's
     * `snapshot()`, instead of starting from `value`.
     */
    snapshot?: StateSnapshot;
    /**
     * Resumes this copy, history and all, from what `save()` returned. It is
     * the same copy, with the same id: only one may resume a save, or two
     * copies would share an id.
     */
    saved?: SavedState;
}
/**
 * A copy of the document with its undo history, as plain data, from which it
 * can be resumed. Each part stores as rows: the snapshot's base and messages,
 * and a row for each step of the history, which refers to messages by id.
 */
export interface SavedState {
    /** The copy's id, which resuming keeps. */
    id: string;
    snapshot: StateSnapshot;
    /** The steps of the history, from the bottom of each stack to the top. */
    history: SavedHistoryStep[];
}
export interface EditOptions {
    /** How the edit came about, such as "type" or "paste". */
    source?: string;
    /** Whether undo can take the edit back. True unless given. */
    history?: boolean;
    /**
     * Whether undo takes the edit back along with the last step, whatever
     * either of them did, even after a checkpoint or an edit from elsewhere.
     * For an app which decides where its steps end: give it with each edit of
     * a step but the first. Right after an undo it starts a step of its own.
     */
    join?: boolean;
}
export interface SavedHistoryStep {
    /** Which stack the step is on, or "current" for the step being typed. */
    stack: "undo" | "redo" | "current";
    /** The first of the step's edits. That of `ids`, if not given. */
    id?: EditId;
    /** The step's own edits, then the reverts which undid and redid it. */
    ids: EditId[];
    /** How many of the ids are the step's own edits. */
    edits: number;
    /** Whether undo or redo passed over the step, which had nothing to take back. */
    skipped: boolean;
    /**
     * The parts of the change which last did, undid or redid the step, if
     * nothing from outside the history has changed the document since. Then
     * undoing or redoing it needs no rebuilding.
     */
    edit?: Array<string | number>;
}
/**
 * An editable document: its value, selection and undo history.
 *
 * Every state is a copy of the document. It works alone, or with other
 * copies: pass each local edit's message to the others with `send`, and give
 * theirs to `receive()`. Messages can arrive in any order and more than once,
 * by any route: through a server, which is a copy like any other, or between
 * peers. Copies which have received the same edits have the same value. Undo
 * takes back this copy's own edits and leaves everyone else's in place.
 *
 * Each copy keeps a log of edits, from which it merges the edits of others.
 * See Log, in internal/merge.ts.
 */
export declare class EditableState {
    /** The edits, and the union string which merges them. */
    [_log]: Log;
    [_history]: EditHistory;
    [_keyer]: Keyer;
    [_selection]: SelectionRange | undefined;
    [_source]: string | null;
    [_send]: ((message: StateMessage, source?: string) => void) | undefined;
    /**
     * Counts the changes to the value from outside the history: remote edits,
     * and local edits which skip it.
     */
    [_foreign]: number;
    /** Changes on every change to the value or the history. */
    [_generation]: number;
    /** Whether undo and redo could change anything, as of a generation. */
    [_canRevertCache]: {
        generation: number;
        results: Map<string, boolean>;
    };
    [_author]: string | undefined;
    [_share]: ((presence: StatePresence) => void) | undefined;
    /**
     * Where the other copies show this one's selection, once it has been
     * shared, in this copy's document: null for nowhere.
     */
    [_shown]: SelectionRange | null | undefined;
    [_seq]: number;
    [_peers]: Map<string, PeerState>;
    /** The latest presence from each copy which came before edits it had seen. */
    [_early]: Map<string, StatePresence>;
    /** The messages which have come while paused, or null if it is not. */
    [_held]: StateMessage[] | null;
    constructor(options?: EditableStateOptions);
    /** The name of this copy of the document. */
    get id(): string;
    get value(): string;
    get history(): EditHistory;
    get keyer(): Keyer;
    get selection(): SelectionRange | undefined;
    get source(): string | null;
    /**
     * For each copy, the highest clock of the edits from it which this one
     * has. Report it to the others for their calls to `trim()`.
     */
    get version(): StateVersion;
    /**
     * A name for the step which undo() would come to first, for an app to
     * keep things of its own by, such as whether the text is as last saved.
     * It stays the same as the step is joined, undone, redone and saved. Right
     * after redo(), it is the step which was redone.
     */
    get undoStep(): string | undefined;
    /**
     * A name for the step which redo() would come to first, like `undoStep`.
     * Right after undo(), it is the step which was undone.
     */
    get redoStep(): string | undefined;
    /**
     * The edits which trim() has discarded, as a version. This copy can take
     * messages from another only if that one had all of these; otherwise,
     * start again from the full history.
     */
    get trimmed(): StateVersion;
    /** The number of edits in the log. */
    get size(): number;
    /**
     * The oldest edit which undo or redo here could still revert, if any.
     * Report it to the other copies with `version`, for their calls to
     * `trim()`: none of them may discard it while this copy may revert it.
     */
    get reach(): EditId | undefined;
    /**
     * The other copies which have shared a selection, and where each is now:
     * the selections move with the text around them, and with the edits of the
     * copies they belong to.
     */
    get peers(): Peer[];
    applyEdit(edit: Edit, options?: string | EditOptions): void;
    /**
     * Takes a message from another copy of the document, in any order and
     * more than once. Returns the change to the value, or null if there was
     * none: the message had come before, or is waiting for one it depends on,
     * or others had already made its change.
     *
     * Throws a TrimmedError if the message needs edits which `trim()` has
     * discarded, as one from a copy which was forgotten too soon can. This copy
     * then has to start again from a snapshot which has them. Throws another
     * error for a message which no copy could have made. Such a message is
     * dropped, and changes nothing.
     *
     * A message can let in others which were waiting for it. If one of those
     * cannot go in, the rest still do, so when this throws, the value may have
     * changed all the same.
     *
     * The selection moves with the text around it, instead of jumping to the
     * remote change, and the history keeps its place.
     */
    receive(message: StateMessage): Edit | null;
    /**
     * Holds the messages given to `receive()` until `resume()`, so that only
     * this copy's own edits change the value: for while an IME is
     * composing, when the text on the page cannot change under it. Edits made
     * meanwhile merge with those held as if they had been made at once.
     */
    pause(): void;
    /**
     * Takes the messages held since `pause()`. Returns the change they made to
     * the value, or null if there was none.
     *
     * Throws what `receive()` throws for any of them, once it has taken the
     * rest, so when this throws, the value may have changed all the same.
     */
    resume(): Edit | null;
    /**
     * Records where the selection is, so that remote edits can move it with
     * the text around it, and shares it with the other copies. Editable calls
     * this as the selection changes. Undefined shows them no selection.
     */
    select(selection: SelectionRange | undefined): void;
    /**
     * A copy's selection as this one knows it, this copy's own by default, to
     * send to a copy which has just connected. Undefined if it shows none.
     */
    presence(id?: string): StatePresence | undefined;
    /**
     * Takes where another copy's selection is, in any order and more than
     * once: only the latest counts. One which comes before an edit its copy had
     * seen waits for it. Returns whether `peers` changed.
     */
    receivePresence(presence: StatePresence): boolean;
    /**
     * Stops showing where another copy's selection is, for when it has
     * disconnected. Returns the presence which says so, for whoever noticed to
     * send to the others, or undefined if the copy showed none.
     *
     * The copy may come back, and shows again with its next presence. Its edits
     * are still expected, so `trim()` keeps what it may not have seen: when it
     * has left for good, call `forget()` as well.
     */
    removePeer(id: string): StatePresence | undefined;
    setValue(newValue: string, options?: string | EditOptions): void;
    /**
     * Takes back the latest group of this copy's edits, leaving everyone
     * else's in place. Skips groups which have nothing left to take back,
     * such as text which someone else has since deleted. Returns the change to
     * the value, or null if there was nothing to undo.
     */
    undo(): Edit | null;
    /** Takes back the latest undo, in the same way. */
    redo(): Edit | null;
    /**
     * Takes back the given edits, whoever made them, leaving every other in
     * place, as undo does for this copy's own: to reject a change, or to bring
     * back what one deleted. It is a step of its own, which undo() takes back.
     * Returns the change to the value, or null if there was nothing to do.
     *
     * Throws a `TrimmedError` if this copy has trimmed any of them. A copy
     * which has trimmed one that this copy has not cannot take the revert, and
     * has to start again from a snapshot.
     */
    revert(ids: EditId[]): Edit | null;
    /**
     * The history of the document, for an app to show what it was, and what
     * changed since, by whom. It goes back to what was last trimmed. To keep it
     * up to date, give it the messages which this sends and receives. For more,
     * or to know the times and authors of edits, which a state does not keep,
     * keep the messages yourself, and review a state made from those.
     */
    review(): Review;
    /**
     * Whether undo() would change anything. A group whose text others have
     * since taken back has nothing to undo, and doesn't count.
     */
    canUndo(): boolean;
    /** Whether redo() would change anything. */
    canRedo(): boolean;
    checkpoint(): void;
    /**
     * Starts over with a new value and an empty history, as a new document:
     * every copy must reset to the same value. Clocks start again, so messages
     * from before the reset must not reach a copy which has reset, nor the
     * other way around. Give the new document an id of its own, wherever
     * documents are named, with its own connections and its own history.
     */
    reset(value?: string): void;
    /**
     * This copy, with its undo history, as plain data, from which it can be
     * resumed with the `saved` option. Only one copy may resume it.
     */
    save(): SavedState;
    /**
     * The document as a base and the messages since, from which a new copy
     * can start with the `snapshot` option. Each part is plain data, which
     * stores as rows: a base for each version trimmed to, and a message for
     * each edit. It holds the log, so call `trim()` first to keep it small.
     */
    snapshot(): StateSnapshot;
    /**
     * The edits which a copy with the given `version` lacks, as messages for
     * it to receive: what to send one which has been away. Throws a
     * TrimmedError if it lacks any which this copy has trimmed. It needs a
     * snapshot from a copy which has them.
     */
    since(version: StateVersion): StateMessage[];
    /**
     * Discards the start of the log, which no message still to come can be
     * concurrent with, and which no copy can still revert, to save memory.
     * Messages are still accepted in any order afterwards.
     *
     * `versions` maps the id of each other copy to a `version` it reported,
     * which may be out of date. Every copy of the document must be accounted
     * for, including any which started from a snapshot, either there or by
     * having sent this one an edit. A copy with neither keeps everything from
     * being discarded, so after starting from a snapshot, `forget()` those in
     * its `version` which have left. A copy which has never had company can trim with no
     * versions.
     *
     * An edit can go once each other copy is known to have integrated it: the
     * latest edit received from it had seen it, or it reported a version
     * which includes it, and this copy has integrated every edit that copy
     * had made by then. Any message still to come from it was made after it
     * saw the edit.
     *
     * `reaches` are the `reach` other copies reported with those versions.
     * Nothing from the oldest of them on, or from this copy's own, is
     * discarded. A copy may be able to revert an edit it made since its report:
     * if it reported no reach, count the first edit received from it since as
     * its reach until it reports again. A copy with a revert on its way keeps it in its reach until
     * the revert is in the version it reports.
     *
     * Returns the number of edits discarded.
     */
    trim(versions?: Record<string, StateVersion>, reaches?: Array<EditId | undefined>): number;
    /**
     * Stops waiting for a copy which has left for good, so that trim() can
     * discard edits it had not seen. The copy must send nothing more which it
     * made before this one forgot it, and make no new edits.
     */
    forget(id: string): void;
    /** This copy's selection as it is shown to the others, to send to them. */
    [_announce](): StatePresence;
    /**
     * Puts a peer's selection where it is in this document, or keeps it until
     * the edits its copy had seen are here.
     */
    [_place](presence: StatePresence): boolean;
    /**
     * Moves every selection the copies share through an edit made by `by`,
     * whose own goes to where the edit was, as everyone can tell it does.
     */
    [_movePeers](edit: Edit, by: string): void;
    /** Follows a change which others have made. */
    [_followRemote](edit: Edit): void;
    /** Follows a revert which this copy has made. */
    [_follow](edit: Edit): void;
    /** Undoes or redoes a step, and sends the revert which did it. */
    [_step](kind: "undo" | "redo"): Edit | null;
    /**
     * Takes a group back, or forward again, by reverting its edits. Returns
     * null if nothing was left of it to take back.
     */
    [_revert](group: HistoryGroup): {
        message: StateMessage;
        edit: Edit;
        mark: number;
    } | null;
    /**
     * The change which taking a group back or forward makes, if it is known
     * without working it out from the log: nothing from outside the history
     * has changed the value since the group last changed.
     */
    [_hint](group: HistoryGroup): Edit | undefined;
    [_canRevert](kind: string, groups: HistoryGroup[]): boolean;
}
