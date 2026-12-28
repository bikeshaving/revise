import type {SelectionRange} from "./contentarea.js";
import {Edit} from "./edit.js";
import {EditHistory, HistoryGroup} from "./internal/history.js";
import {Keyer} from "./internal/keyer.js";
import {
	addEdit,
	countEdits,
	createLog,
	forgetCopy,
	joinLog,
	messagesSince,
	placeSelection,
	readValue,
	receiveMessage,
	revertEdits,
	reverting,
	Review,
	snapshotLog,
	trimLog,
	worse,
} from "./internal/merge.js";
import type {Log, ReviewSpan, StateSnapshot} from "./internal/merge.js";
import {checkPresence, compareIds, TrimmedError} from "./internal/message.js";
import type {
	EditId,
	StateMessage,
	StatePresence,
	StateVersion,
} from "./internal/message.js";

const _log = Symbol.for("EditableState._log");
const _history = Symbol.for("EditableState._history");
const _keyer = Symbol.for("EditableState._keyer");
const _selection = Symbol.for("EditableState._selection");
const _source = Symbol.for("EditableState._source");
const _send = Symbol.for("EditableState._send");
const _foreign = Symbol.for("EditableState._foreign");
const _generation = Symbol.for("EditableState._generation");
const _canRevertCache = Symbol.for("EditableState._canRevertCache");
const _canRevert = Symbol.for("EditableState._canRevert");
const _step = Symbol.for("EditableState._step");
const _revert = Symbol.for("EditableState._revert");
const _hint = Symbol.for("EditableState._hint");
const _author = Symbol.for("EditableState._author");
const _share = Symbol.for("EditableState._share");
const _shown = Symbol.for("EditableState._shown");
const _seq = Symbol.for("EditableState._seq");
const _peers = Symbol.for("EditableState._peers");
const _held = Symbol.for("EditableState._held");
const _early = Symbol.for("EditableState._early");
const _announce = Symbol.for("EditableState._announce");
const _place = Symbol.for("EditableState._place");
const _follow = Symbol.for("EditableState._follow");
const _movePeers = Symbol.for("EditableState._movePeers");
const _followRemote = Symbol.for("EditableState._followRemote");

export type {SelectionRange};
export type {EditId, StateMessage, StatePresence, StateSnapshot, StateVersion};
export {Keyer, TrimmedError};
export type {EditHistory, HistoryGroup};
export type {Review, ReviewSpan};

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

/**
 * Where `index` in the old text ends up after `edit`. An index inside
 * deleted text moves to where the deletion was. An index where text is
 * inserted stays before the insertion, unless `after` is true.
 */
function mapIndex(edit: Edit, index: number, after: boolean): number {
	let oldIndex = 0;
	let newIndex = 0;
	for (const op of edit.operations()) {
		if (op.type === "insert") {
			if (index === oldIndex && !after) {
				return newIndex;
			}

			newIndex += op.value.length;
		} else {
			const length = op.end - op.start;
			if (index < oldIndex + length) {
				return op.type === "retain" ? newIndex + index - oldIndex : newIndex;
			}

			oldIndex += length;
			if (op.type === "retain") {
				newIndex += length;
			}
		}
	}

	return newIndex + index - oldIndex;
}

/**
 * Moves a selection through an edit which someone else made. Text inserted
 * at either end of a range stays outside it, and text inserted at a caret
 * goes after the caret.
 */
export function mapSelection(
	selection: SelectionRange,
	edit: Edit,
): SelectionRange {
	if (selection.start === selection.end) {
		const index = mapIndex(edit, selection.start, false);
		return {start: index, end: index, direction: selection.direction};
	}

	const start = mapIndex(edit, selection.start, true);
	const end = Math.max(start, mapIndex(edit, selection.end, false));
	return {start, end, direction: selection.direction};
}

/**
 * The caret an edit leaves: after the last thing it changed. Undefined if it
 * changed nothing.
 */
function caretAfter({parts}: Edit): SelectionRange | undefined {
	let index: number | undefined;
	let shift = 0;
	for (let i = 0; i < parts.length - 1; i += 3) {
		const deleted = (parts[i + 1] as string).length;
		const inserted = (parts[i + 2] as string).length;
		if (deleted || inserted) {
			index = (parts[i] as number) + shift + inserted;
			shift += inserted - deleted;
		}
	}

	return index === undefined
		? undefined
		: {start: index, end: index, direction: "none"};
}

function isSameSelection(
	a: SelectionRange | null | undefined,
	b: SelectionRange | null | undefined,
): boolean {
	return a && b
		? a.start === b.start &&
			a.end === b.end &&
			(a.start === a.end || a.direction === b.direction)
		: a === b;
}

/** Whether a copy has sent an edit since it sent a presence. */
function isOutdated(log: Log, {id, parents}: StatePresence): boolean {
	const latest = log.version.get(id) ?? 0;
	// An edit's clock is greater than that of all its copy had seen before.
	return latest > 0 && !parents.some(([clock, site]) =>
		site === id ? clock >= latest : clock > latest);
}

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

function nameStep(group: HistoryGroup | undefined): string | undefined {
	return group && `${group.id[0]}@${group.id[1]}`;
}

function generateId(): string {
	return Math.random().toString(36).slice(2, 10);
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
export class EditableState {
	/** The edits, and the union string which merges them. */
	declare [_log]: Log;
	declare [_history]: EditHistory;
	declare [_keyer]: Keyer;
	declare [_selection]: SelectionRange | undefined;
	declare [_source]: string | null;
	declare [_send]:
		((message: StateMessage, source?: string) => void) | undefined;

	/**
	 * Counts the changes to the value from outside the history: remote edits,
	 * and local edits which skip it.
	 */
	declare [_foreign]: number;

	/** Changes on every change to the value or the history. */
	declare [_generation]: number;

	/** Whether undo and redo could change anything, as of a generation. */
	declare [_canRevertCache]: {
		generation: number;
		results: Map<string, boolean>;
	};

	declare [_author]: string | undefined;
	declare [_share]: ((presence: StatePresence) => void) | undefined;

	/**
	 * Where the other copies show this one's selection, once it has been
	 * shared, in this copy's document: null for nowhere.
	 */
	declare [_shown]: SelectionRange | null | undefined;
	declare [_seq]: number;
	declare [_peers]: Map<string, PeerState>;

	/** The latest presence from each copy which came before edits it had seen. */
	declare [_early]: Map<string, StatePresence>;

	/** The messages which have come while paused, or null if it is not. */
	declare [_held]: StateMessage[] | null;

	constructor(options?: EditableStateOptions) {
		const saved = options?.saved;
		const snapshot = saved ? saved.snapshot : options?.snapshot;
		const id = saved ? saved.id : options?.id ?? generateId();
		this[_log] = snapshot
			? joinLog(id, snapshot)
			: createLog(id, options?.value ?? "");
		this[_history] = new EditHistory(options?.undoLimit);
		if (saved) {
			// Steps saved with their change are exact as they were: nothing has
			// happened since, and none of the count of outside changes, 0, either.
			for (const step of saved.history) {
				const group = new HistoryGroup(step.ids, {
					id: step.id,
					edits: step.edits,
					edit: step.edit ? new Edit(step.edit) : null,
					mark: step.edit ? 0 : -1,
					skipped: step.skipped,
				});
				if (step.stack === "current") {
					this[_history].current = group;
				} else if (step.stack === "undo") {
					this[_history].undoStack.push(group);
				} else {
					this[_history].redoStack.push(group);
				}
			}
		}

		this[_keyer] = new Keyer();
		this[_selection] = undefined;
		this[_source] = null;
		const send = options?.send;
		const author = options?.author;
		const now = options?.now;
		this[_send] =
			send && ((message, source) => {
				if (author !== undefined) {
					message.author = author;
				}

				if (source !== undefined) {
					message.source = source;
				}

				if (now) {
					message.time = Math.floor(now());
				}

				send(message);
			});
		this[_author] = author;
		this[_share] = options?.share;
		this[_shown] = undefined;
		this[_seq] = 0;
		this[_peers] = new Map();
		this[_early] = new Map();
		this[_held] = null;
		this[_foreign] = 0;
		this[_generation] = 0;
		this[_canRevertCache] = {generation: -1, results: new Map()};
	}

	/** The name of this copy of the document. */
	get id(): string {
		return this[_log].id;
	}

	get value(): string {
		return readValue(this[_log]);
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

	/**
	 * For each copy, the highest clock of the edits from it which this one
	 * has. Report it to the others for their calls to `trim()`.
	 */
	get version(): StateVersion {
		return Object.fromEntries(this[_log].version);
	}

	/**
	 * A name for the step which undo() would come to first, for an app to
	 * keep things of its own by, such as whether the text is as last saved.
	 * It stays the same as the step is joined, undone, redone and saved. Right
	 * after redo(), it is the step which was redone.
	 */
	get undoStep(): string | undefined {
		const {current, undoStack} = this[_history];
		return nameStep(current ?? undoStack[undoStack.length - 1]);
	}

	/**
	 * A name for the step which redo() would come to first, like `undoStep`.
	 * Right after undo(), it is the step which was undone.
	 */
	get redoStep(): string | undefined {
		const {redoStack} = this[_history];
		return nameStep(redoStack[redoStack.length - 1]);
	}

	/**
	 * The edits which trim() has discarded, as a version. This copy can take
	 * messages from another only if that one had all of these; otherwise,
	 * start again from the full history.
	 */
	get trimmed(): StateVersion {
		return Object.fromEntries(this[_log].trimmed);
	}

	/** The number of edits in the log. */
	get size(): number {
		return countEdits(this[_log]);
	}

	/**
	 * The oldest edit which undo or redo here could still revert, if any.
	 * Report it to the other copies with `version`, for their calls to
	 * `trim()`: none of them may discard it while this copy may revert it.
	 */
	get reach(): EditId | undefined {
		let reach: EditId | undefined;
		for (const group of this[_history].groups()) {
			for (const {clock, site} of group.runs) {
				const id: EditId = [clock, site];
				if (!reach || compareIds(id, reach) < 0) {
					reach = id;
				}
			}
		}

		return reach;
	}

	/**
	 * The other copies which have shared a selection, and where each is now:
	 * the selections move with the text around them, and with the edits of the
	 * copies they belong to.
	 */
	get peers(): Peer[] {
		const peers: Peer[] = [];
		for (const [id, {author, selection}] of this[_peers]) {
			if (selection) {
				peers.push({
					id,
					...(author === undefined ? {} : {author}),
					selection: {...selection},
				});
			}
		}

		return peers;
	}

	applyEdit(edit: Edit, options?: string | EditOptions): void {
		let source: string | undefined;
		let recordHistory = true;
		let join = false;
		if (typeof options === "string") {
			source = options;
		} else if (options) {
			source = options.source;
			recordHistory = options.history ?? true;
			join = options.join ?? false;
		}

		edit = edit.normalize();
		this[_generation]++;
		let message: StateMessage | undefined;
		if (edit.parts.length > 1) {
			message = addEdit(this[_log], edit);
		}

		this[_keyer].transform(edit);
		if (message && recordHistory && source !== "history") {
			this[_history].append(edit, message.id, this[_foreign], join);
		} else if (message) {
			// Edits on either side of one outside the history are not grouped.
			this[_foreign]++;
			this[_history].checkpoint();
		}

		this[_selection] = selectionRangeFromEdit(edit);
		this[_movePeers](edit, this.id);
		this[_source] = source ?? null;
		// Last, because whoever sends it may look at the state.
		if (message) {
			this[_send]?.(message, source);
		}
	}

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
	receive(message: StateMessage): Edit | null {
		if (this[_held]) {
			this[_held].push(message);
			return null;
		}

		let edit: Edit | null = null;
		try {
			receiveMessage(this[_log], message, ({id}, step) => {
				edit = edit ? edit.compose(step) : step;
				this[_movePeers](step, id[1]);
			});
		} finally {
			// Whatever went in counts, even if something else could not.
			if (edit) {
				this[_followRemote](edit);
			}
		}

		return edit && caretAfter(edit) ? edit : null;
	}

	/**
	 * Holds the messages given to `receive()` until `resume()`, so that only
	 * this copy's own edits change the value: for while an IME is
	 * composing, when the text on the page cannot change under it. Edits made
	 * meanwhile merge with those held as if they had been made at once.
	 */
	pause(): void {
		this[_held] ??= [];
	}

	/**
	 * Takes the messages held since `pause()`. Returns the change they made to
	 * the value, or null if there was none.
	 *
	 * Throws what `receive()` throws for any of them, once it has taken the
	 * rest, so when this throws, the value may have changed all the same.
	 */
	resume(): Edit | null {
		const held = this[_held] ?? [];
		this[_held] = null;
		let change: Edit | null = null;
		let error: unknown;
		for (const message of held) {
			try {
				const edit = this.receive(message);
				if (edit) {
					change = change ? change.compose(edit) : edit;
				}
			} catch (err) {
				error = worse(error, err);
			}
		}

		if (error) {
			throw error;
		}

		return change;
	}

	/**
	 * Records where the selection is, so that remote edits can move it with
	 * the text around it, and shares it with the other copies. Editable calls
	 * this as the selection changes. Undefined shows them no selection.
	 */
	select(selection: SelectionRange | undefined): void {
		this[_selection] = selection && {...selection};
		if (selection ? !isSameSelection(selection, this[_shown]) : this[_shown]) {
			this[_shown] = selection ? {...selection} : null;
			this[_share]?.(this[_announce]());
		}
	}

	/**
	 * A copy's selection as this one knows it, this copy's own by default, to
	 * send to a copy which has just connected. Undefined if it shows none.
	 */
	presence(id = this.id): StatePresence | undefined {
		if (id === this.id) {
			return this[_shown] ? this[_announce]() : undefined;
		}

		const peer = this[_peers].get(id);
		return peer?.selection
			? {
				id,
				seq: peer.seq,
				parents: Array.from(this[_log].heads.values()),
				selection: {...peer.selection},
				...(peer.author === undefined ? {} : {author: peer.author}),
			}
			: undefined;
	}

	/**
	 * Takes where another copy's selection is, in any order and more than
	 * once: only the latest counts. One which comes before an edit its copy had
	 * seen waits for it. Returns whether `peers` changed.
	 */
	receivePresence(presence: StatePresence): boolean {
		checkPresence(presence);
		const {id, seq, author, selection} = presence;
		const peer = this[_peers].get(id);
		const latest = this[_early].get(id) ?? peer;
		const last = latest?.seq ?? -1;
		// Anyone may say that a copy has left, by its last presence without the
		// selection, and that it was there after all, by the presence itself.
		if (
			id === this.id ||
			seq < last ||
			(seq === last && !!selection === !!latest?.selection)
		) {
			return false;
		} else if (!selection) {
			// It has nowhere to be placed, so no edit to wait for either.
			this[_early].delete(id);
			this[_peers].set(id, {seq, author, selection});
			return !!peer?.selection;
		}

		return this[_place](presence);
	}

	/**
	 * Stops showing where another copy's selection is, for when it has
	 * disconnected. Returns the presence which says so, for whoever noticed to
	 * send to the others, or undefined if the copy showed none.
	 *
	 * The copy may come back, and shows again with its next presence. Its edits
	 * are still expected, so `trim()` keeps what it may not have seen: when it
	 * has left for good, call `forget()` as well.
	 */
	removePeer(id: string): StatePresence | undefined {
		const latest = this[_early].get(id) ?? this[_peers].get(id);
		if (!latest || !(latest.selection || this[_peers].get(id)?.selection)) {
			return undefined;
		}

		const {seq, author} = latest;
		this[_early].delete(id);
		this[_peers].set(id, {seq, author, selection: null});
		return {
			id,
			seq,
			parents: Array.from(this[_log].heads.values()),
			selection: null,
			...(author === undefined ? {} : {author}),
		};
	}

	setValue(newValue: string, options?: string | EditOptions): void {
		const edit = Edit.diff(this.value, newValue);
		this.applyEdit(edit, options);
	}

	/**
	 * Takes back the latest group of this copy's edits, leaving everyone
	 * else's in place. Skips groups which have nothing left to take back,
	 * such as text which someone else has since deleted. Returns the change to
	 * the value, or null if there was nothing to undo.
	 */
	undo(): Edit | null {
		return this[_step]("undo");
	}

	/** Takes back the latest undo, in the same way. */
	redo(): Edit | null {
		return this[_step]("redo");
	}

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
	revert(ids: EditId[]): Edit | null {
		const {trimmed} = this[_log];
		for (const id of ids) {
			if (id[0] <= (trimmed.get(id[1]) ?? 0)) {
				throw new TrimmedError(id, "cannot be reverted once it is trimmed");
			}
		}

		const result = revertEdits(this[_log], ids);
		if (!result) {
			return null;
		}

		const {message, edit} = result;
		this[_generation]++;
		this[_history].checkpoint();
		this[_follow](edit);
		this[_history].append(edit, message.id, this[_foreign]);
		this[_history].checkpoint();
		// Last, as for an edit.
		this[_send]?.(message);
		return edit;
	}

	/**
	 * The history of the document, for an app to show what it was, and what
	 * changed since, by whom. It goes back to what was last trimmed. To keep it
	 * up to date, give it the messages which this sends and receives. For more,
	 * or to know the times and authors of edits, which a state does not keep,
	 * keep the messages yourself, and review a state made from those.
	 */
	review(): Review {
		return new Review(this[_log]);
	}

	/**
	 * Whether undo() would change anything. A group whose text others have
	 * since taken back has nothing to undo, and doesn't count.
	 */
	canUndo(): boolean {
		const {current, undoStack} = this[_history];
		return this[_canRevert]("undo", [
			...(current ? [current] : []),
			...undoStack.slice().reverse(),
		]);
	}

	/** Whether redo() would change anything. */
	canRedo(): boolean {
		return this[_canRevert]("redo", this[_history].redoStack.slice().reverse());
	}

	checkpoint(): void {
		this[_history].checkpoint();
	}

	/**
	 * Starts over with a new value and an empty history, as a new document:
	 * every copy must reset to the same value. Clocks start again, so messages
	 * from before the reset must not reach a copy which has reset, nor the
	 * other way around. Give the new document an id of its own, wherever
	 * documents are named, with its own connections and its own history.
	 */
	reset(value = ""): void {
		this[_log] = createLog(this[_log].id, value);
		this[_generation]++;
		this[_history] = new EditHistory(this[_history].limit);
		this[_keyer] = new Keyer();
		this[_shown] = undefined;
		this[_peers].clear();
		this[_early].clear();
		this[_held] &&= [];
		this[_selection] = undefined;
		this[_source] = "reset";
	}

	/**
	 * This copy, with its undo history, as plain data, from which it can be
	 * resumed with the `saved` option. Only one copy may resume it.
	 */
	save(): SavedState {
		const {current, undoStack, redoStack} = this[_history];
		const step = (
			group: HistoryGroup,
			stack: SavedHistoryStep["stack"],
		): SavedHistoryStep => ({
			stack,
			id: group.id,
			ids: group.ids,
			edits: group.edits,
			skipped: group.skipped,
			...(group.mark === this[_foreign] && group.edit !== null
				? {edit: group.edit.parts.slice()}
				: {}),
		});
		return {
			id: this.id,
			snapshot: this.snapshot(),
			history: [
				...undoStack.map((group) => step(group, "undo")),
				...(current ? [step(current, "current")] : []),
				...redoStack.map((group) => step(group, "redo")),
			],
		};
	}

	/**
	 * The document as a base and the messages since, from which a new copy
	 * can start with the `snapshot` option. Each part is plain data, which
	 * stores as rows: a base for each version trimmed to, and a message for
	 * each edit. It holds the log, so call `trim()` first to keep it small.
	 */
	snapshot(): StateSnapshot {
		return snapshotLog(this[_log]);
	}

	/**
	 * The edits which a copy with the given `version` lacks, as messages for
	 * it to receive: what to send one which has been away. Throws a
	 * TrimmedError if it lacks any which this copy has trimmed. It needs a
	 * snapshot from a copy which has them.
	 */
	since(version: StateVersion): StateMessage[] {
		return messagesSince(this[_log], version);
	}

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
	trim(
		versions: Record<string, StateVersion> = {},
		reaches: Array<EditId | undefined> = [],
	): number {
		let keep = this.reach;
		for (const reach of reaches) {
			if (reach && (!keep || compareIds(reach, keep) < 0)) {
				keep = reach;
			}
		}

		return trimLog(this[_log], versions, keep);
	}

	/**
	 * Stops waiting for a copy which has left for good, so that trim() can
	 * discard edits it had not seen. The copy must send nothing more which it
	 * made before this one forgot it, and make no new edits.
	 */
	forget(id: string): void {
		forgetCopy(this[_log], id);
		this[_peers].delete(id);
		this[_early].delete(id);
	}

	/** This copy's selection as it is shown to the others, to send to them. */
	[_announce](): StatePresence {
		// The time, so that a copy which is resumed carries on from before.
		this[_seq] = Math.max(this[_seq] + 1, Date.now());
		const shown = this[_shown];
		return {
			id: this.id,
			seq: this[_seq],
			parents: Array.from(this[_log].heads.values()),
			selection: shown ? {...shown} : null,
			...(this[_author] === undefined ? {} : {author: this[_author]}),
		};
	}

	/**
	 * Puts a peer's selection where it is in this document, or keeps it until
	 * the edits its copy had seen are here.
	 */
	[_place](presence: StatePresence): boolean {
		const {id, seq, author} = presence;
		const selection = placeSelection(this[_log], presence);
		if (selection === undefined) {
			this[_early].set(id, presence);
			return false;
		}

		this[_early].delete(id);
		const last = this[_peers].get(id);
		// One from before the copy's latest edit here says less than the edit.
		if (selection && last?.selection && isOutdated(this[_log], presence)) {
			last.seq = seq;
			return false;
		}

		this[_peers].set(id, {seq, author, selection});
		return !isSameSelection(selection, last?.selection ?? null);
	}

	/**
	 * Moves every selection the copies share through an edit made by `by`,
	 * whose own goes to where the edit was, as everyone can tell it does.
	 */
	[_movePeers](edit: Edit, by: string): void {
		const move = (id: string, selection: SelectionRange): SelectionRange =>
			(id === by ? caretAfter(edit) : undefined) ??
			mapSelection(selection, edit);
		for (const [id, peer] of this[_peers]) {
			if (peer.selection) {
				peer.selection = move(id, peer.selection);
			}
		}

		if (this[_shown]) {
			this[_shown] = move(this.id, this[_shown]);
		}
	}

	/** Follows a change which others have made. */
	[_followRemote](edit: Edit): void {
		for (const presence of this[_early].values()) {
			this[_place](presence);
		}

		// Local edits on either side of a remote edit are not grouped.
		this[_foreign]++;
		this[_generation]++;
		this[_history].checkpoint();
		this[_keyer].transform(edit);
		if (this[_selection]) {
			this[_selection] = mapSelection(this[_selection], edit);
		}

		this[_source] = "remote";
	}

	/** Follows a revert which this copy has made. */
	[_follow](edit: Edit): void {
		this[_keyer].transform(edit);
		this[_selection] = selectionRangeFromEdit(edit);
		this[_movePeers](edit, this.id);
		this[_source] = "history";
	}

	/** Undoes or redoes a step, and sends the revert which did it. */
	[_step](kind: "undo" | "redo"): Edit | null {
		this[_generation]++;
		let message: StateMessage | undefined;
		const edit = this[_history][kind]((group) => {
			const result = this[_revert](group);
			message = result?.message;
			return result && {id: result.message.id, ...result};
		});
		// Last, as for an edit.
		if (message) {
			this[_send]?.(message);
		}

		return edit;
	}

	/**
	 * Takes a group back, or forward again, by reverting its edits. Returns
	 * null if nothing was left of it to take back.
	 */
	[_revert](
		group: HistoryGroup,
	): {message: StateMessage; edit: Edit; mark: number} | null {
		const result = revertEdits(
			this[_log],
			group.revertible(),
			this[_hint](group),
		);
		if (!result) {
			return null;
		}

		const {message, edit} = result;
		this[_follow](edit);
		return {message, edit, mark: this[_foreign]};
	}

	/**
	 * The change which taking a group back or forward makes, if it is known
	 * without working it out from the log: nothing from outside the history
	 * has changed the value since the group last changed.
	 */
	[_hint](group: HistoryGroup): Edit | undefined {
		return group.mark === this[_foreign] && group.edit !== null
			? group.edit.invert().normalize()
			: undefined;
	}

	[_canRevert](kind: string, groups: HistoryGroup[]): boolean {
		const cache = this[_canRevertCache];
		if (cache.generation !== this[_generation]) {
			cache.results.clear();
			cache.generation = this[_generation];
		}

		let result = cache.results.get(kind);
		if (result === undefined) {
			result = groups.some((group) => {
				if (group.skipped) {
					return false;
				}

				const hint = this[_hint](group);
				return hint
					? hint.parts.length > 1
					: !!reverting(this[_log], group.revertible());
			});
			cache.results.set(kind, result);
		}

		return result;
	}
}
