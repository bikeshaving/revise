import type {SelectionRange} from "./contentarea.js";
import {Edit} from "./edit.js";
import {EditHistory, revertible} from "./history.js";
import type {HistoryGroup} from "./history.js";
import {Keyer} from "./keyer.js";
import {
	changeOf,
	closure,
	compareIds,
	fold,
	indexAfter,
	isVisible,
	keyOf,
	lift,
	MIN_LIMIT,
	Successor,
	unapply,
} from "./merge.js";
import type {
	EditId,
	Entry,
	Peer,
	Rebuilt,
	Seen,
	Segment,
	StateMessage,
	StateSnapshot,
	StateVersion,
} from "./merge.js";

const _value = Symbol.for("EditableState._value");
const _history = Symbol.for("EditableState._history");
const _keyer = Symbol.for("EditableState._keyer");
const _selection = Symbol.for("EditableState._selection");
const _source = Symbol.for("EditableState._source");
const _id = Symbol.for("EditableState._id");
const _length = Symbol.for("EditableState._length");
const _send = Symbol.for("EditableState._send");
const _publish = Symbol.for("EditableState._publish");
const _revert = Symbol.for("EditableState._revert");
const _generation = Symbol.for("EditableState._generation");
const _canRevertCache = Symbol.for("EditableState._canRevertCache");
const _canRevertGeneration = Symbol.for("EditableState._canRevertGeneration");
const _canRevert = Symbol.for("EditableState._canRevert");
const _foreign = Symbol.for("EditableState._foreign");
const _hint = Symbol.for("EditableState._hint");
const _start = Symbol.for("EditableState._start");
const _receive = Symbol.for("EditableState._receive");
const _revertEdits = Symbol.for("EditableState._revertEdits");
const _reverting = Symbol.for("EditableState._reverting");
const _has = Symbol.for("EditableState._has");
const _clock = Symbol.for("EditableState._clock");
const _log = Symbol.for("EditableState._log");
const _order = Symbol.for("EditableState._order");
const _sites = Symbol.for("EditableState._sites");
const _heads = Symbol.for("EditableState._heads");
const _waiting = Symbol.for("EditableState._waiting");
const _version = Symbol.for("EditableState._version");
const _latest = Symbol.for("EditableState._latest");
const _trimmed = Symbol.for("EditableState._trimmed");
const _segments = Symbol.for("EditableState._segments");
const _live = Symbol.for("EditableState._live");
const _folded = Symbol.for("EditableState._folded");
const _peers = Symbol.for("EditableState._peers");
const _entry = Symbol.for("EditableState._entry");
const _link = Symbol.for("EditableState._link");
const _segmentsFor = Symbol.for("EditableState._segmentsFor");
const _windowStart = Symbol.for("EditableState._windowStart");
const _revertedAfter = Symbol.for("EditableState._revertedAfter");
const _preview = Symbol.for("EditableState._preview");
const _adopt = Symbol.for("EditableState._adopt");
const _seenOf = Symbol.for("EditableState._seenOf");
const _integrate = Symbol.for("EditableState._integrate");
const _countUnseen = Symbol.for("EditableState._countUnseen");
const _isStale = Symbol.for("EditableState._isStale");
const _pinned = Symbol.for("EditableState._pinned");
const _settle = Symbol.for("EditableState._settle");
const _indexOf = Symbol.for("EditableState._indexOf");
const _checkpointBefore = Symbol.for("EditableState._checkpointBefore");
const _rebuild = Symbol.for("EditableState._rebuild");
const _replay = Symbol.for("EditableState._replay");

export type {SelectionRange};
export type {EditId, StateMessage, StateSnapshot, StateVersion};
export type {HistoryGroup};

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

export interface SavedHistoryStep {
	/** Which stack the step is on, or "current" for the step being typed. */
	stack: "undo" | "redo" | "current";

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
 * Each copy keeps a log of edits. The document is what you get by replaying
 * the log in the order of its ids over a union string, which keeps deleted
 * characters so that concurrent insertions can be ordered against them. Each
 * edit is lifted onto the union string according to what its author had
 * seen.
 *
 * The copy keeps the union string for the end of the log, but only as much
 * of it as an edit still to come could need: the recent edits which some
 * other copy has not yet been seen to have seen stay live, with their
 * characters marked, and the rest are folded into plain text. A new edit is
 * lifted straight onto it wherever its id falls among the live edits.
 *
 * Folding is a guess about the edits still to come: a copy which has fallen
 * far behind, or which has never been heard from, does not hold it back.
 * When an edit arrives which had not seen a folded edit, the copy rewinds
 * the document to the latest point in its log which every later edit has
 * seen, and replays the edits after it. Reverting a folded edit does the
 * same on the side.
 */
export class EditableState {
	declare [_id]: string;

	/** The value, or null until it is next read from the union string. */
	declare [_value]: string | null;

	/** The length of the value. */
	declare [_length]: number;
	declare [_history]: EditHistory;
	declare [_keyer]: Keyer;
	declare [_selection]: SelectionRange | undefined;
	declare [_source]: string | null;
	declare [_send]: ((message: StateMessage) => void) | undefined;

	/**
	 * Counts the changes to the value from outside the history: remote edits,
	 * and local edits which skip it.
	 */
	declare [_foreign]: number;

	/** Changes on every change to the value or the history. */
	declare [_generation]: number;
	declare [_canRevertCache]: Map<string, boolean>;
	declare [_canRevertGeneration]: number;

	declare [_clock]: number;

	/** The edits in the order of their ids. */
	declare [_log]: Entry[];

	/** The edits in the order they were integrated. */
	declare [_order]: Entry[];

	/** The edits in the log from each copy, in the order of their ids. */
	declare [_sites]: Map<string, Entry[]>;
	declare [_heads]: Map<string, EditId>;
	declare [_waiting]: StateMessage[];
	declare [_version]: Map<string, number>;

	/** For each copy, what the latest edit integrated from it had seen. */
	declare [_latest]: Map<string, Seen>;

	/** For each copy, the highest clock of its edits which trim() discarded. */
	declare [_trimmed]: Map<string, number>;

	/** The union string for the end of the log. */
	declare [_segments]: Segment[];

	/** The edits whose characters are marked in the union string. */
	declare [_live]: Entry[];

	/** For each copy, the highest clock of its edits in the log which are not live. */
	declare [_folded]: Map<string, number>;
	declare [_peers]: Map<string, Peer>;

	constructor(options?: EditableStateOptions) {
		const saved = options?.saved;
		const snapshot = saved ? saved.snapshot : options?.snapshot;
		this[_id] = saved ? saved.id : options?.id ?? generateId();
		this[_start](snapshot ? snapshot.base : options?.value ?? "");
		if (snapshot) {
			// The latest edit from each copy in the base is a head: an edit
			// made on the base has seen them, and everything they had.
			for (const other in snapshot.trimmed) {
				const clock = snapshot.trimmed[other];
				const id: EditId = [clock, other];
				this[_trimmed].set(other, clock);
				this[_version].set(other, clock);
				this[_heads].set(keyOf(id), id);
				this[_clock] = Math.max(this[_clock], clock);
			}

			for (const message of snapshot.messages) {
				this[_receive](message);
			}
		}

		this[_history] = new EditHistory();
		if (saved) {
			// Steps saved with their change are exact as they were: nothing has
			// happened since, and none of the count of outside changes, 0, either.
			for (const step of saved.history) {
				const group = {
					ids: step.ids,
					edits: step.edits,
					edit: step.edit ? new Edit(step.edit) : null,
					mark: step.edit ? 0 : -1,
					skipped: step.skipped,
				};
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
		this[_send] = options?.send;
		this[_foreign] = 0;
		this[_generation] = 0;
		this[_canRevertCache] = new Map<string, boolean>();
		this[_canRevertGeneration] = -1;
	}

	/** The name of this copy of the document. */
	get id(): string {
		return this[_id];
	}

	get value(): string {
		if (this[_value] === null) {
			let value = "";
			for (const segment of this[_segments]) {
				if (isVisible(segment)) {
					value += segment.text;
				}
			}

			this[_value] = value;
		}

		return this[_value];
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
		return Object.fromEntries(this[_version]);
	}

	/**
	 * The edits which trim() has discarded, as a version. This copy can take
	 * messages from another only if that one had all of these; otherwise,
	 * start again from the full history.
	 */
	get trimmed(): StateVersion {
		return Object.fromEntries(this[_trimmed]);
	}

	/** The number of edits in the log. */
	get size(): number {
		return this[_log].length;
	}

	/**
	 * The oldest edit which undo or redo here could still revert, if any.
	 * Report it to the other copies with `version`, for their calls to
	 * `trim()`: none of them may discard it while this copy may revert it.
	 */
	get reach(): EditId | undefined {
		let reach: EditId | undefined;
		for (const group of this[_history].groups()) {
			for (const id of group.ids) {
				if (!reach || compareIds(id, reach) < 0) {
					reach = id;
				}
			}
		}

		return reach;
	}

	applyEdit(
		edit: Edit,
		options?: string | {source?: string; history?: boolean},
	): void {
		let source: string | undefined;
		let recordHistory = true;
		if (typeof options === "string") {
			source = options;
		} else if (options) {
			source = options.source;
			recordHistory = options.history ?? true;
		}

		edit = edit.normalize();
		this[_generation]++;
		const message = edit.parts.length === 1 ? undefined : this[_publish](edit);
		this[_keyer].transform(edit);
		if (message && recordHistory && source !== "history") {
			this[_history].append(edit, message.id, this[_foreign]);
		} else if (message) {
			// Edits on either side of one outside the history are not grouped.
			this[_foreign]++;
			this[_history].checkpoint();
		}

		this[_selection] = selectionRangeFromEdit(edit);
		this[_source] = source ?? null;
	}

	/**
	 * Takes a message from another copy of the document, in any order and
	 * more than once. Returns whether the value changed.
	 *
	 * The selection moves with the text around it, instead of jumping to the
	 * remote change, and the history keeps its place.
	 */
	receive(message: StateMessage): boolean {
		const edit = this[_receive](message);
		if (!edit) {
			return false;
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
		return true;
	}

	/**
	 * Records where the selection is, so that remote edits can move it with
	 * the text around it. Editable calls this as the selection changes.
	 */
	select(selection: SelectionRange | undefined): void {
		this[_selection] = selection && {...selection};
	}

	setValue(
		newValue: string,
		options?: string | {source?: string; history?: boolean},
	): void {
		const edit = Edit.diff(this.value, newValue);
		this.applyEdit(edit, options);
	}

	/**
	 * Takes back the latest group of this copy's edits, leaving everyone
	 * else's in place. Skips groups which have nothing left to take back,
	 * such as text which someone else has since deleted.
	 */
	undo(): boolean {
		this[_generation]++;
		return this[_history].undo((group) => this[_revert](group));
	}

	redo(): boolean {
		this[_generation]++;
		return this[_history].redo((group) => this[_revert](group));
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
	 * every copy must reset to the same value.
	 */
	reset(value = ""): void {
		this[_start](value);
		this[_generation]++;
		this[_history] = new EditHistory();
		this[_keyer] = new Keyer();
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
			ids: group.ids.slice(),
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
		// The document before the log, from the changes the edits in it made
		// here, in the order they were integrated.
		let base = this.value;
		const order = this[_order];
		if (order.length) {
			let changes = order[0].applied;
			for (let i = 1; i < order.length; i++) {
				changes = changes.compose(order[i].applied);
			}

			base = unapply(changes, base);
		}

		return {
			base,
			trimmed: Object.fromEntries(this[_trimmed]),
			messages: [
				...this[_log].map((entry) => ({
					id: entry.id,
					parents: entry.parents,
					...(entry.edit
						? {edit: entry.edit.parts.slice()}
						: {revert: entry.reverts!.map((target) => target.id)}),
				})),
				...this[_waiting],
			],
		};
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
	 * being discarded. A copy which has never had company can trim with no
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
	 * discarded. A copy with a revert on its way keeps it in its reach until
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

		// For each other copy, what it is known to have integrated.
		const known = new Map<string, Map<string, number>>();
		for (const [site, seen] of this[_latest]) {
			if (site !== this[_id]) {
				known.set(site, new Map(seen));
			}
		}

		for (const site in versions) {
			if (site === this[_id]) {
				continue;
			}

			const report = versions[site];
			let covered = known.get(site);
			if (!covered) {
				covered = new Map();
				known.set(site, covered);
			}

			// The report counts once this copy has every edit which the
			// reporting one had made.
			if ((report[site] ?? 0) <= (this[_version].get(site) ?? 0)) {
				for (const other in report) {
					if ((covered.get(other) ?? 0) < report[other]) {
						covered.set(other, report[other]);
					}
				}
			}
		}

		let k = 0;
		while (k < this[_log].length) {
			if (keep && compareIds(this[_log][k].id, keep) >= 0) {
				break;
			}

			// Trimming fixes whether an edit is in effect, so every copy must
			// have its reverts too, and theirs, or an edit still to come could
			// see it differently.
			const isEverywhere = (entry: Entry): boolean => {
				const [clock, site] = entry.id;
				for (const covered of known.values()) {
					if ((covered.get(site) ?? 0) < clock) {
						return false;
					}
				}

				return entry.revertedBy === null ||
					entry.revertedBy.every(isEverywhere);
			};

			if (!isEverywhere(this[_log][k])) {
				break;
			}

			k++;
		}

		// An edit goes only with its reverts, which come after it: a revert
		// whose edit is gone could not be replayed.
		for (let cut = -1; cut !== k;) {
			cut = k = this[_checkpointBefore](k);
			for (let i = 0; i < k; i++) {
				if (this[_revertedAfter](this[_log][i], k)) {
					k = i;
					break;
				}
			}
		}

		if (k === 0) {
			return 0;
		}

		// Every edit still to come has seen the discarded edits, so none of
		// them needs to stay live.
		const folding = new Set<Entry>();
		const discarded = new Set<Entry>();
		for (const entry of this[_log].splice(0, k)) {
			discarded.add(entry);
			const [clock, site] = entry.id;
			if ((this[_trimmed].get(site) ?? 0) < clock) {
				this[_trimmed].set(site, clock);
			}

			// The log holds a copy's edits in order, so this is its first.
			const entries = this[_sites].get(site)!;
			entries.shift();
			if (!entries.length) {
				this[_sites].delete(site);
			}

			if (entry.live) {
				entry.live = false;
				folding.add(entry);
			}
		}

		// A checkpoint splits the edits by when they arrived as well.
		this[_order] = this[_order].filter((entry) => !discarded.has(entry));
		if (folding.size) {
			this[_live] = this[_live].filter((entry) => entry.live);
			this[_segments] = fold(this[_segments], folding);
		}

		for (const peer of this[_peers].values()) {
			peer.unseen = this[_countUnseen](peer.seen);
		}

		return k;
	}

	/**
	 * Stops waiting for a copy which has left for good, so that trim() can
	 * discard edits it had not seen. The copy must send nothing more which it
	 * made before this one forgot it, and make no new edits.
	 */
	forget(id: string): void {
		this[_latest].delete(id);
		this[_peers].delete(id);
	}

	/** Starts the log over from `value`, as a new document. */
	[_start](value: string): void {
		this[_value] = value;
		this[_length] = value.length;
		this[_clock] = 0;
		this[_log] = [];
		this[_order] = [];
		this[_sites] = new Map<string, Entry[]>();
		this[_heads] = new Map<string, EditId>();
		this[_waiting] = [];
		this[_version] = new Map<string, number>();
		this[_latest] = new Map<string, Seen>();
		this[_trimmed] = new Map<string, number>();
		this[_live] = [];
		this[_folded] = new Map<string, number>();
		this[_peers] = new Map<string, Peer>();
		this[_segments] = value
			? [{text: value, ins: null, dels: null, dead: false}]
			: [];
	}

	/** Adds a local edit to the log and sends its message. */
	[_publish](edit: Edit): StateMessage {
		const length = edit.parts[edit.parts.length - 1];
		if (length !== this[_length]) {
			throw new Error(
				`Edit is for a document of length ${length}, but the document has length ${this[_length]}`,
			);
		}

		const message: StateMessage = {
			id: [this[_clock] + 1, this[_id]],
			parents: Array.from(this[_heads].values()),
			edit: edit.parts.slice(),
		};
		this[_integrate](message);
		if (this[_send]) {
			this[_send](message);
		}

		return message;
	}

	/**
	 * Takes a message from another copy, and any waiting messages which it
	 * lets in. Returns the change to the value, or null if there was none:
	 * the message was a duplicate, or it is waiting for an edit it depends
	 * on.
	 */
	[_receive](message: StateMessage): Edit | null {
		if (this[_has](message.id)) {
			return null;
		}

		this[_waiting].push(message);
		let change: Edit | null = null;
		for (let progress = true; progress;) {
			progress = false;
			for (let i = 0; i < this[_waiting].length; i++) {
				const next = this[_waiting][i];
				if (this[_has](next.id)) {
					this[_waiting].splice(i--, 1);
				} else if (next.parents.every((parent) => this[_has](parent))) {
					this[_waiting].splice(i--, 1);
					const step = this[_integrate](next);
					change = change ? change.compose(step) : step;
					progress = true;
				}
			}
		}

		return change;
	}

	/** Whether the edit with the given id is in the log, or was trimmed from it. */
	[_has](id: EditId): boolean {
		return (!!this[_entry](id) || id[0] <= (this[_trimmed].get(id[1]) ?? 0));
	}

	/**
	 * Takes a group back, or forward again, by reverting its edits, and sends
	 * the revert. Returns null if nothing was left of it to take back.
	 */
	[_revert](
		group: HistoryGroup,
	): {id: EditId; edit: Edit; mark: number} | null {
		const result = this[_revertEdits](revertible(group), this[_hint](group));
		if (!result) {
			return null;
		}

		const {message, edit} = result;
		if (this[_send]) {
			this[_send](message);
		}

		this[_keyer].transform(edit);
		this[_selection] = selectionRangeFromEdit(edit);
		this[_source] = "history";
		return {id: message.id, edit, mark: this[_foreign]};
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
		if (this[_canRevertGeneration] !== this[_generation]) {
			this[_canRevertCache].clear();
			this[_canRevertGeneration] = this[_generation];
		}

		let result = this[_canRevertCache].get(kind);
		if (result === undefined) {
			result = groups.some((group) => {
				if (group.skipped) {
					return false;
				}

				const hint = this[_hint](group);
				return hint
					? hint.parts.length > 1
					: !!this[_reverting](revertible(group));
			});
			this[_canRevertCache].set(kind, result);
		}

		return result;
	}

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
	[_revertEdits](
		ids: EditId[],
		change?: Edit,
	): {message: StateMessage; edit: Edit} | null {
		const known = change !== undefined && !this[_live].length;
		let rebuilt: Rebuilt | undefined;
		if (known) {
			if (
				!change.operations().some((op) => op.type !== "retain") ||
				!ids.some((id) => this[_entry](id))
			) {
				return null;
			}
		} else {
			const preview = this[_preview](ids);
			if (!preview) {
				return null;
			}

			rebuilt = preview.rebuilt;
		}

		const message: StateMessage = {
			id: [this[_clock] + 1, this[_id]],
			parents: Array.from(this[_heads].values()),
			revert: ids.filter((id) => this[_entry](id)),
		};
		const edit = this[_integrate](message, known ? change : undefined, rebuilt);
		return {message, edit};
	}

	/**
	 * The change which reverting the given edits would make, without making
	 * it, or null if there is nothing left of them to take back.
	 */
	[_reverting](ids: EditId[]): Edit | null {
		const preview = this[_preview](ids);
		return preview && preview.change;
	}

	/**
	 * The change which reverting the given edits would make, and the union
	 * string rebuilt to work it out, if it had to be, which serves for the
	 * revert itself.
	 */
	[_preview](ids: EditId[]): {change: Edit; rebuilt?: Rebuilt} | null {
		const targets: Entry[] = [];
		for (const id of ids) {
			const entry = this[_entry](id);
			if (entry && !targets.includes(entry)) {
				targets.push(entry);
			}
		}

		if (!targets.length) {
			return null;
		}

		// A revert which is not in the log, linked to its targets for now.
		const probe: Entry = {
			id: [this[_clock] + 1, this[_id]],
			parents: [],
			edit: null,
			reverts: null,
			revertedBy: null,
			seen: new Map<string, number>(),
			applied: undefined!,
			live: true,
		};
		// As in integrating a revert, the value as it is comes first.
		void this.value;
		this[_link](probe, targets.map((target) => target.id));
		try {
			const rebuilt = this[_segmentsFor](closure(targets));
			const change = changeOf(
				rebuilt ? rebuilt.segments : this[_segments],
				probe,
			);
			return change.operations().some((op) => op.type !== "retain")
				? {change, rebuilt}
				: null;
		} finally {
			for (const target of targets) {
				const others = target.revertedBy!.filter((other) => other !== probe);
				target.revertedBy = others.length ? others : null;
			}
		}
	}

	/** Whether a revert of `entry`, or of one of its reverts, is at or after `k`. */
	[_revertedAfter](entry: Entry, k: number): boolean {
		if (entry.revertedBy !== null) {
			for (const revert of entry.revertedBy) {
				if (this[_indexOf](revert.id) >= k || this[_revertedAfter](revert, k)) {
					return true;
				}
			}
		}

		return false;
	}

	/** Records that `entry` reverts the edits with the given ids. */
	[_link](entry: Entry, ids: EditId[]): void {
		const targets: Entry[] = [];
		for (const id of ids) {
			const target = this[_entry](id);
			if (target && !targets.includes(target)) {
				targets.push(target);
				target.revertedBy = target.revertedBy === null
					? [entry]
					: [...target.revertedBy, entry];
			}
		}

		entry.reverts = targets;
	}

	/**
	 * A union string which marks the characters of every edit in `entries`:
	 * the one at hand, if it does, or one rebuilt from far enough back.
	 */
	[_segmentsFor](entries: Set<Entry>): Rebuilt | undefined {
		if (Array.from(entries).every((entry) => entry.live)) {
			return undefined;
		}

		// The rebuilt union string starts as plain text, so it has to start
		// before every one of the edits, live or not.
		let first: Entry | undefined;
		for (const entry of entries) {
			if (!first || compareIds(entry.id, first.id) < 0) {
				first = entry;
			}
		}

		if (!first) {
			return undefined;
		}

		const k = this[_windowStart](
			this[_checkpointBefore](this[_indexOf](first.id)),
		);
		const left: Entry[] = [];
		const segments = this[_rebuild](
			k,
			(entry) => entries.has(entry),
			undefined,
			left,
		);
		const live = new Set(left);
		return {
			k,
			keep: (entry) => entries.has(entry) || live.has(entry),
			segments,
		};
	}

	/**
	 * The latest checkpoint at or before `k` from which every revert in the
	 * log after it can be replayed: the edits whose being in effect it changes
	 * come after it too.
	 */
	[_windowStart](k: number): number {
		for (;;) {
			let earliest = k;
			for (let i = k; i < this[_log].length; i++) {
				const entry = this[_log][i];
				if (entry.reverts !== null) {
					for (const target of closure(entry.reverts)) {
						earliest = Math.min(earliest, this[_indexOf](target.id));
					}
				}
			}

			if (earliest >= k) {
				return k;
			}

			k = this[_checkpointBefore](earliest);
		}
	}

	/**
	 * What an edit with the given parents has seen: everything they had seen,
	 * and everything trim() discarded, which every edit still to come has
	 * seen.
	 */
	[_seenOf](id: EditId, parents: EditId[]): Seen {
		// The usual case, typing: the edit's only parent is the last edit from
		// the same site, so it has seen what that one had, and that edit.
		if (parents.length === 1 && parents[0][1] === id[1]) {
			const parent = this[_entry](parents[0]);
			if (parent && parent.seen instanceof Successor) {
				let covered = true;
				for (const [site, clock] of this[_trimmed]) {
					if ((parent.seen.get(site) ?? 0) < clock) {
						covered = false;
						break;
					}
				}

				if (covered) {
					return new Successor(parent.seen.base, id[1], id[0]);
				}
			}
		}

		const seen = new Map(this[_trimmed]);
		for (const parent of parents) {
			const entry = this[_entry](parent);
			if (!entry) {
				continue;
			}

			for (const [site, clock] of entry.seen) {
				if ((seen.get(site) ?? 0) < clock) {
					seen.set(site, clock);
				}
			}
		}

		seen.delete(id[1]);
		return new Successor(seen, id[1], id[0]);
	}

	[_integrate](message: StateMessage, known?: Edit, rebuilt?: Rebuilt): Edit {
		const {id, parents} = message;
		const entry: Entry = {
			id,
			parents,
			edit: message.edit ? new Edit(message.edit) : null,
			reverts: null,
			revertedBy: null,
			seen: this[_seenOf](id, parents),
			applied: undefined!,
			live: true,
		};

		// An edit whose parents are exactly this copy's heads has seen
		// everything here, and its id is greater than all of them.
		const direct =
			parents.length === this[_heads].size &&
			parents.every((parent) => this[_heads].has(keyOf(parent)));

		let position = this[_log].length;
		while (position > 0 && compareIds(this[_log][position - 1].id, id) > 0) {
			position--;
		}

		this[_log].splice(position, 0, entry);
		for (const parent of parents) {
			this[_heads].delete(keyOf(parent));
		}

		this[_heads].set(keyOf(id), id);
		this[_version].set(id[1], id[0]);
		this[_latest].set(id[1], entry.seen);
		this[_clock] = Math.max(this[_clock], id[0]);
		let entries = this[_sites].get(id[1]);
		if (!entries) {
			this[_sites].set(id[1], (entries = []));
		}

		// A site's edits arrive in order, because each has seen the last.
		entries.push(entry);

		// Every other site's latest edit had not seen this one.
		const unseen = direct ? 0 : this[_countUnseen](entry.seen);
		for (const [site, peer] of this[_peers]) {
			if (site !== id[1]) {
				peer.unseen++;
			}
		}

		if (id[1] !== this[_id]) {
			// A site which is this far behind is likely to stay so for a while,
			// so let it fall twice as far behind before folding without it.
			const peer = this[_peers].get(id[1]);
			if (peer) {
				peer.seen = entry.seen;
				peer.unseen = unseen;
				peer.limit = Math.max(peer.limit, 2 * unseen);
			} else {
				this[_peers].set(id[1], {
					seen: entry.seen,
					unseen,
					limit: Math.max(MIN_LIMIT, 2 * unseen),
				});
			}
		}

		if (message.revert) {
			// The value as it is, before linking the revert changes what the
			// union string shows: rebuilding rewinds from it.
			void this.value;
			this[_link](entry, message.revert);
		}

		let change: Edit;
		if (known) {
			// Nothing is live, so the union string is the document, apart from
			// where deleted text was: the change applies to it as it stands,
			// and the revert is folded at once.
			const plain: Entry = {...entry, reverts: null, edit: known};
			lift(this[_segments], plain, true);
			this[_segments] = fold(this[_segments], new Set([plain]));
			change = known;
			entry.live = false;
			if ((this[_folded].get(id[1]) ?? 0) < id[0]) {
				this[_folded].set(id[1], id[0]);
			}
		} else if (rebuilt) {
			const {k, keep, segments} = rebuilt;
			change = this[_adopt](
				k,
				(other) => other === entry || keep(other),
				segments,
				entry,
			);
		} else if (entry.reverts !== null) {
			const affected = closure(entry.reverts);
			if (Array.from(affected).every((other) => other.live)) {
				change = changeOf(this[_segments], entry);
				this[_live].push(entry);
			} else {
				change = this[_replay](position, entry);
			}
		} else if (direct) {
			lift(this[_segments], entry, true);
			change = entry.edit!;
			this[_live].push(entry);
		} else if (this[_isStale](entry)) {
			change = this[_replay](position, entry);
		} else {
			change = lift(this[_segments], entry, false, this[_length])!;
			this[_live].push(entry);
		}

		entry.applied = change;
		this[_order].push(entry);
		this[_value] = null;
		for (let i = 1; i < change.parts.length; i += 3) {
			this[_length] +=
				(change.parts[i + 1] as string).length -
				(change.parts[i] as string).length;
		}

		this[_settle]();
		return change;
	}

	/** The number of edits in the log which an edit with this `seen` has not seen. */
	[_countUnseen](seen: Seen): number {
		let count = 0;
		for (const [site, entries] of this[_sites]) {
			count += entries.length - indexAfter(entries, seen.get(site) ?? 0);
		}

		return count;
	}

	/** Whether the edit had not seen an edit which has been folded. */
	[_isStale](entry: Entry): boolean {
		for (const [site, clock] of this[_folded]) {
			if ((entry.seen.get(site) ?? 0) < clock) {
				return true;
			}
		}

		return false;
	}

	/**
	 * A test for whether an edit must stay live: whether the latest edit from
	 * some other site had not seen it, so that the next might not have either.
	 * A site which has fallen too far behind is not waited for.
	 */
	[_pinned](): (entry: Entry) => boolean {
		const peers: Peer[] = [];
		for (const peer of this[_peers].values()) {
			if (peer.unseen > 0 && peer.unseen <= peer.limit) {
				peers.push(peer);
			}
		}

		// For each site, the latest clock which all of those peers have seen.
		const floors = new Map<string, number>();
		return (entry) => {
			const [clock, site] = entry.id;
			let floor = floors.get(site);
			if (floor === undefined) {
				floor = Infinity;
				for (const peer of peers) {
					floor = Math.min(floor, peer.seen.get(site) ?? 0);
				}

				floors.set(site, floor);
			}

			return clock > floor;
		};
	}

	/** Folds the live edits which no longer need to be. */
	[_settle](): void {
		if (!this[_live].length) {
			return;
		}

		const pinned = this[_pinned]();
		// An edit which has been reverted can be folded, fixing whether it is
		// in effect, once no copy could still be missing a revert of it.
		const settled = (entry: Entry): boolean =>
			(!entry.live || !pinned(entry)) &&
			(entry.revertedBy === null || entry.revertedBy.every(settled));
		const folding = new Set<Entry>();
		for (const entry of this[_live]) {
			if (settled(entry)) {
				const [clock, site] = entry.id;
				entry.live = false;
				folding.add(entry);
				if ((this[_folded].get(site) ?? 0) < clock) {
					this[_folded].set(site, clock);
				}
			}
		}

		if (folding.size) {
			this[_live] = this[_live].filter((entry) => entry.live);
			this[_segments] = fold(this[_segments], folding);
		}
	}

	/** The entry in the log with the given id, if there is one. */
	[_entry](id: EditId): Entry | undefined {
		const entry = this[_log][this[_indexOf](id)];
		return entry && entry.id[0] === id[0] && entry.id[1] === id[1]
			? entry
			: undefined;
	}

	/** The position in the log of the edit with the given id, or where it would go. */
	[_indexOf](id: EditId): number {
		let low = 0;
		let high = this[_log].length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (compareIds(this[_log][mid].id, id) < 0) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}

		return low;
	}

	/**
	 * The latest log position at or before `position` which is a checkpoint:
	 * every entry at or after it has seen every entry before it.
	 */
	[_checkpointBefore](position: number): number {
		// The earliest entry which some entry at or after `k` has not seen.
		let first: Entry | undefined;
		let k = position;
		let scanned = this[_log].length;
		for (;;) {
			for (let i = scanned - 1; i >= k; i--) {
				const entry = this[_log][i];
				for (const [site, entries] of this[_sites]) {
					const other = entries[indexAfter(entries, entry.seen.get(site) ?? 0)];
					if (
						other &&
						compareIds(other.id, entry.id) < 0 &&
						(!first || compareIds(other.id, first.id) < 0)
					) {
						first = other;
					}
				}
			}

			scanned = k;
			if (!first) {
				return k;
			}

			// No position after that entry and up to `k` can be a checkpoint.
			const next = this[_indexOf](first.id);
			if (next >= k) {
				return k;
			}

			k = next;
		}
	}

	/**
	 * Builds the union string for the log from position `k`, which must be a
	 * checkpoint, by rewinding the document to it and lifting each edit after
	 * it in turn. Nothing is hidden at a checkpoint, because every edit after
	 * it has seen everything before it.
	 *
	 * An edit is folded once every edit after it in the log has seen it,
	 * unless `keep` says to leave its characters marked.
	 *
	 * `added`, if given, is an entry which is in the log but not yet in the
	 * document.
	 */
	[_rebuild](
		k: number,
		keep: (entry: Entry) => boolean,
		added?: Entry,
		left?: Entry[],
	): Segment[] {
		const window = this[_log].slice(k);
		const size = window.length;

		// A checkpoint splits the edits by when they arrived as well, so the
		// edits after it are the last to have changed the document.
		let text = this.value;
		for (let i = 1, n = size - (added ? 1 : 0); i <= n; i++) {
			text = unapply(this[_order][this[_order].length - i].applied, text);
		}

		// For each site, the positions in the window of its edits which are
		// not yet folded, and for each position, the latest clock from that
		// site which every edit from there on has seen.
		const queues = new Map<
			string,
			{indexes: number[]; head: number; floors: number[]}
		>();
		for (let i = 0; i < size; i++) {
			const site = window[i].id[1];
			let queue = queues.get(site);
			if (!queue) {
				queues.set(site, (queue = {indexes: [], head: 0, floors: []}));
			}

			queue.indexes.push(i);
		}

		for (const [site, {floors}] of queues) {
			floors[size] = Infinity;
			for (let i = size - 1; i >= 0; i--) {
				floors[i] = Math.min(floors[i + 1], window[i].seen.get(site) ?? 0);
			}
		}

		// The step after which each edit has been seen by every edit after it.
		const seenBy: number[] = [];
		for (let i = 0; i < size; i++) {
			for (const queue of queues.values()) {
				const floor = queue.floors[i + 1];
				while (queue.head < queue.indexes.length) {
					const index = queue.indexes[queue.head];
					if (index > i || window[index].id[0] > floor) {
						break;
					}

					queue.head++;
					seenBy[index] = i;
				}
			}
		}

		// The step after which each edit is folded, or none if it stays live.
		// An edit which has been reverted waits for its reverts, which come
		// after it: folding it fixes whether it is in effect, so an edit which
		// had not seen one of them would see it wrong, unless that revert is
		// folded too, so that the edit is replayed.
		const positions = new Map<Entry, number>();
		for (let i = 0; i < size; i++) {
			positions.set(window[i], i);
		}

		const steps: number[] = [];
		const buckets = new Map<number, Entry[]>();
		for (let j = size - 1; j >= 0; j--) {
			const entry = window[j];
			let step = keep(entry) ? Infinity : seenBy[j];
			if (entry.revertedBy !== null) {
				for (const revert of entry.revertedBy) {
					const position = positions.get(revert);
					step = Math.max(
						step,
						position === undefined ? Infinity : steps[position],
					);
				}
			}

			steps[j] = step;
			if (step === Infinity) {
				if (left && !keep(entry)) {
					left.push(entry);
				}
			} else {
				let bucket = buckets.get(step);
				if (!bucket) {
					buckets.set(step, (bucket = []));
				}

				bucket.push(entry);
			}
		}

		let segments: Segment[] = text
			? [{text, ins: null, dels: null, dead: false}]
			: [];
		for (let i = 0; i < size; i++) {
			if (window[i].edit !== null) {
				lift(segments, window[i], false);
			}

			const bucket = buckets.get(i);
			if (bucket) {
				segments = fold(segments, new Set(bucket));
			}
		}

		return segments;
	}

	/**
	 * Integrates an edit which had not seen a folded edit, by rebuilding the
	 * union string from a checkpoint with the edit in its place.
	 */
	[_replay](position: number, added: Entry): Edit {
		const pinned = this[_pinned]();
		// The edits whose being in effect `added` changes stay live, so that
		// its change can be read from the union string.
		const affected = added.reverts === null
			? new Set<Entry>()
			: closure(added.reverts);
		const keep = (entry: Entry): boolean =>
			entry === added || affected.has(entry) || pinned(entry);
		const k = this[_windowStart](this[_checkpointBefore](position));
		const left: Entry[] = [];
		const segments = this[_rebuild](k, keep, added, left);
		const live = new Set(left);
		return this[_adopt](
			k,
			(entry) => keep(entry) || live.has(entry),
			segments,
			added,
		);
	}

	/**
	 * Takes a union string rebuilt from position `k`, in which the edits which
	 * `keep` says stayed live, and returns the change which `added` made.
	 */
	[_adopt](
		k: number,
		keep: (entry: Entry) => boolean,
		segments: Segment[],
		added: Entry,
	): Edit {
		this[_segments] = segments;

		// The edits which stayed live in the rebuilt union string. Live edits
		// from before the checkpoint are not in it.
		for (const entry of this[_live]) {
			entry.live = false;
		}

		this[_live] = [];
		for (let i = k; i < this[_log].length; i++) {
			const entry = this[_log][i];
			if (keep(entry)) {
				entry.live = true;
				this[_live].push(entry);
			}
		}

		this[_folded].clear();
		for (const [site, entries] of this[_sites]) {
			for (let i = entries.length - 1; i >= 0; i--) {
				if (!entries[i].live) {
					this[_folded].set(site, entries[i].id[0]);
					break;
				}
			}
		}

		return changeOf(this[_segments], added);
	}
}
