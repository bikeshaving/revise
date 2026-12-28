import {Edit} from "../edit.js";
import {decodeMessages, encodeMessages} from "./codec.js";
import {checkMessage, clockIn, compareIds, TrimmedError} from "./message.js";
import type {
	EditId,
	StateMessage,
	StatePresence,
	StateVersion,
} from "./message.js";
import {synthesize} from "./parts.js";
import * as S from "./subseq.js";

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
export class Entry implements Seen {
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

	constructor(
		id: EditId,
		parents: EditId[] | null,
		edit: Array<string | number> | null,
		base: Map<string, number>,
	) {
		this.id = id;
		this.parents = parents;
		this.edit = edit;
		this.reverts = null;
		this.revertedBy = null;
		this.base = base;
		this.applied = undefined!;
		this.live = true;
		this.length = edit ? lengthAfter(edit) : undefined;
	}

	get(site: string): number | undefined {
		return site === this.id[1] ? this.id[0] : this.base.get(site);
	}

	*[Symbol.iterator](): Iterator<[string, number]> {
		yield *this.base;
		yield [this.id[1], this.id[0]];
	}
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

/** The edges of the document. */
const START: Edge = {};
const END: Edge = {};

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
 * How many edits a site can be behind, at least, before the edits it has not
 * seen stop waiting for it.
 */
const MIN_LIMIT = 64;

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

/** How many edits a hold keeps on either side at first. */
const MIN_HOLD = 32;

/**
 * How many times its size a hold can grow to, as edits come after it, before
 * it lets go of the oldest.
 */
const MAX_HOLD = 8;

/** The length of a document after an edit. */
function lengthAfter(parts: Array<string | number>): number {
	let length = parts[parts.length - 1] as number;
	for (let i = 1; i < parts.length; i += 3) {
		length += (parts[i + 1] as string).length - (parts[i] as string).length;
	}

	return length;
}

function keyOf(id: EditId): string {
	return id[0] + "@" + id[1];
}

function hasSeen(seen: Seen, entry: Entry): boolean {
	return (seen.get(entry.id[1]) ?? 0) >= entry.id[0];
}

/** Whether an edit is in effect: no revert of it is, other than `absent`. */
function isActive(entry: Entry, absent?: Entry): boolean {
	if (entry === absent) {
		return false;
	} else if (entry.revertedBy !== null) {
		for (const revert of entry.revertedBy) {
			if (isActive(revert, absent)) {
				return false;
			}
		}
	}

	return true;
}

/** Whether an edit was in effect for an author who had seen `seen`. */
function isActiveIn(entry: Entry, seen: Seen): boolean {
	if (entry.revertedBy !== null) {
		for (const revert of entry.revertedBy) {
			if (hasSeen(seen, revert) && isActiveIn(revert, seen)) {
				return false;
			}
		}
	}

	return true;
}

/** Whether a run is in the document, as if `absent` had not happened. */
function isVisible(segment: Segment, absent?: Entry): boolean {
	if (
		segment.dead || (segment.ins !== null && !isActive(segment.ins, absent))
	) {
		return false;
	} else if (segment.dels !== null) {
		for (const entry of segment.dels) {
			if (isActive(entry, absent)) {
				return false;
			}
		}
	}

	return true;
}

/** Whether a run was in the document of an author who had seen `seen`. */
function isVisibleIn(segment: Segment, seen: Seen): boolean {
	if (
		segment.dead ||
		(segment.ins !== null &&
			!(hasSeen(seen, segment.ins) && isActiveIn(segment.ins, seen)))
	) {
		return false;
	} else if (segment.dels !== null) {
		for (const entry of segment.dels) {
			if (hasSeen(seen, entry) && isActiveIn(entry, seen)) {
				return false;
			}
		}
	}

	return true;
}

/**
 * The edits whose being in effect a revert of `targets` can change: the
 * targets, and the targets of any of them which are reverts, and so on.
 */
function closure(targets: Entry[]): Set<Entry> {
	const result = new Set<Entry>();
	const stack = targets.slice();
	while (stack.length) {
		const entry = stack.pop()!;
		if (!result.has(entry)) {
			result.add(entry);
			if (entry.reverts !== null) {
				stack.push(...entry.reverts);
			}
		}
	}

	return result;
}

/** The index of the first of one site's entries with a clock after `clock`. */
function indexAfter(entries: Entry[], clock: number): number {
	let low = 0;
	let high = entries.length;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (entries[mid].id[0] > clock) {
			high = mid;
		} else {
			low = mid + 1;
		}
	}

	return low;
}

/** The text which `edit` was applied to, given the text it produced. */
function unapply(edit: Edit, text: string): string {
	let result = "";
	let i = 0;
	for (const op of edit.operations()) {
		if (op.type === "retain") {
			result += text.slice(i, i + op.end - op.start);
			i += op.end - op.start;
		} else if (op.type === "delete") {
			result += op.value;
		} else {
			i += op.value.length;
		}
	}

	return result;
}

/** Splits the segment at `index` in two, `offset` characters in. */
function split(segments: Segment[], index: number, offset: number): void {
	const segment = segments[index];
	const {end} = segment;
	segment.end = null;
	segments.splice(index + 1, 0, {
		text: segment.text.slice(offset),
		ins: segment.ins,
		dels: segment.dels,
		dead: false,
		left: segment.ins && endOf(segment),
		right: segment.right,
		start: null,
		end,
	});
	segment.text = segment.text.slice(0, offset);
}

function startOf(segment: Segment | undefined): Edge {
	return segment ? (segment.start ??= {}) : END;
}

function endOf(segment: Segment | undefined): Edge {
	return segment ? (segment.end ??= {}) : START;
}

/** A union string of plain text. */
function plain(text: string): Segment[] {
	return text
		? [
			{
				text,
				ins: null,
				dels: null,
				dead: false,
				left: null,
				right: null,
				start: null,
				end: null,
			},
		]
		: [];
}

/**
 * Where an insertion goes which its author typed just before `index`: the
 * index to put it at, and the edge on its right.
 *
 * Between the characters on either side which its author knew of, there may
 * be insertions its author had not seen. If those were typed between the same
 * two characters, the later id goes first. If not, they say where they belong:
 * one typed against a character in the gap stays with that character, so that
 * what one person types stays together, whether they typed it forward or put
 * each part in front of the last. This is the order of YATA and Fugue, which
 * comes out the same whatever order the insertions are taken in.
 */
function place(
	segments: Segment[],
	index: number,
	entry: Entry,
): [index: number, right: Edge] {
	const left = endOf(segments[index - 1]);
	const isUnseen = (segment: Segment): boolean =>
		!segment.dead && segment.ins !== null && !hasSeen(entry, segment.ins);
	let end = index;
	if (
		index < segments.length &&
		isUnseen(segments[index]) &&
		segments[index].left !== left
	) {
		// Typed against something further left, as is all that follows from it.
		// Only the edge on the right remains to be found. The next edit of a
		// run of typing has the same one as the last.
		const {ins, right} = segments[index - 1] ?? {};
		if (
			ins &&
			right &&
			ins.base === entry.base &&
			ins.id[1] === entry.id[1] &&
			ins.id[0] === entry.id[0] - 1
		) {
			return [index, right];
		}

		while (end < segments.length && isUnseen(segments[end])) {
			end++;
		}

		return [index, startOf(segments[end])];
	}

	const starts = new Set<Edge>();
	while (end < segments.length && isUnseen(segments[end])) {
		const {start} = segments[end++];
		if (start !== null) {
			starts.add(start);
		}
	}

	const right = startOf(segments[end]);
	const ends = new Set<Edge>();
	let result = index;
	let isTentative = false;
	for (let i = index; i < end; i++) {
		if (!isTentative) {
			result = i;
		}

		const segment = segments[i];
		if (segment.left === left) {
			if (segment.right === right) {
				if (compareIds(segment.ins!.id, entry.id) < 0) {
					return [result, right];
				}

				isTentative = false;
			} else {
				isTentative = starts.has(segment.right!);
			}
		} else if (!ends.has(segment.left!)) {
			return [result, right];
		}

		if (segment.end !== null) {
			ends.add(segment.end);
		}
	}

	return [isTentative ? result : end, right];
}

/** A place in the union string, between two segments. */
interface Cursor {
	index: number;

	/** The length of the document before it. */
	length: number;
}

/**
 * Lifts an edit from its author's document onto the union string, and
 * returns the change it makes to this copy's document, of length `length`,
 * if that is given.
 *
 * The author could see the characters of the edits it had seen, less those
 * which such an edit had deleted. An insertion goes after the character on
 * its left in the author's document; see `place` for where, if others are
 * there too.
 *
 * `all` says the edit had seen every edit in the log. Then `cursor`, if
 * given, is where to start looking, and is left where the edit was: edits
 * mostly come near the last one.
 */
function lift(
	segments: Segment[],
	entry: Entry,
	all: boolean,
	length?: number,
	cursor?: Cursor,
): Edit | undefined {
	const want = length !== undefined;
	const insertSeq: S.Subseq = [];
	const deleteSeq: S.Subseq = [];
	let inserted = "";
	let deleted = "";
	// The characters of this copy's document which are behind the cursor.
	let passed = 0;
	const pass = (size: number, deleting: boolean): void => {
		passed += size;
		S.pushSegment(insertSeq, size, false);
		S.pushSegment(deleteSeq, size, deleting);
	};

	// The cursor is `offset` characters into the segment at `i`. After the
	// author's nth character it sits immediately behind that character.
	let i = 0;
	let offset = 0;
	const operations = new Edit(entry.edit!).operations();
	let skipped = 0;
	if (cursor) {
		// Back to before the last character which the edit leaves in place, so
		// that it still finds its way to right behind it.
		const start = operations[0].type === "retain" ? operations[0].end : 0;
		({index: i, length: skipped} = cursor);
		while (i > 0 && skipped >= start) {
			i--;
			if (isVisible(segments[i])) {
				skipped -= segments[i].text.length;
			}
		}

		cursor.length = skipped;
	}

	for (const op of operations) {
		if (cursor && op.type === "retain") {
			if (op === operations[operations.length - 1]) {
				break;
			}

			cursor.length += op.end - op.start - skipped;
		} else if (cursor && op.type === "insert") {
			cursor.length += op.value.length;
		}

		if (op.type === "insert") {
			if (offset > 0) {
				split(segments, i++, offset);
				offset = 0;
			}

			const left = endOf(segments[i - 1]);
			const [index, right] = all
				? [i, startOf(segments[i])]
				: place(segments, i, entry);
			for (; i < index; i++) {
				if (want && isVisible(segments[i])) {
					pass(segments[i].text.length, false);
				}
			}

			segments.splice(i++, 0, {
				text: op.value,
				ins: entry,
				dels: null,
				dead: false,
				left,
				right,
				start: null,
				end: null,
			});
			if (want) {
				S.pushSegment(insertSeq, op.value.length, true);
				inserted += op.value;
			}

			continue;
		}

		const deleting = op.type === "delete";
		const count = op.end - op.start - skipped;
		skipped = 0;
		for (let n = count; n > 0;) {
			if (i >= segments.length) {
				throw new Error("Edit does not fit the document it was made for");
			}

			let segment = segments[i];
			const visible = all ? isVisible(segment) : isVisibleIn(segment, entry);
			if (!visible) {
				if (want && isVisible(segment)) {
					pass(segment.text.length, false);
				}

				i++;
				continue;
			}

			const size = Math.min(n, segment.text.length - offset);
			n -= size;
			if (!deleting) {
				if (want && isVisible(segment)) {
					pass(size, false);
				}

				offset += size;
				if (offset === segment.text.length) {
					i++;
					offset = 0;
				}

				continue;
			}

			if (offset > 0) {
				split(segments, i++, offset);
				offset = 0;
				segment = segments[i];
			}

			if (size < segment.text.length) {
				split(segments, i, size);
			}

			if (want && isVisible(segment)) {
				pass(size, true);
				deleted += segment.text;
			}

			segment.dels = segment.dels === null ? [entry] : [...segment.dels, entry];

			i++;
		}
	}

	if (cursor) {
		cursor.index = i;
		cursor.length -= offset;
	}

	if (!want) {
		return undefined;
	}

	S.pushSegment(insertSeq, length - passed, false);
	S.pushSegment(deleteSeq, length - passed, false);
	return new Edit(synthesize(insertSeq, inserted, deleteSeq, deleted));
}

/**
 * Stops recording which characters belong to the given edits, which every
 * edit still to be lifted has seen. The characters they inserted become
 * plain text, and the characters they deleted are dropped.
 *
 * A dropped run leaves a marker if there is a live insertion on either side
 * of it. An insertion still to come at one side of the run has to stop
 * there, instead of being ordered against the insertions on the other side.
 */
function fold(segments: Segment[], entries: Set<Entry>): Segment[] {
	const result: Segment[] = [];
	let last: Segment | undefined;
	// Drops a marker at the end which has no live insertion before it.
	const dropMarker = (): void => {
		if (last !== undefined && last.dead) {
			const before = result[result.length - 2];
			if (before === undefined || before.ins === null) {
				result.pop();
				last = before;
			}
		}
	};

	for (const segment of segments) {
		// What is folded stays as it is now: an edit which has been reverted
		// keeps its characters hidden, and its deletions undone.
		if (segment.ins !== null && entries.has(segment.ins)) {
			if (isActive(segment.ins)) {
				segment.ins = null;
				segment.left = null;
				segment.right = null;
			} else {
				segment.dead = true;
			}
		}

		if (segment.dels !== null && segment.dels.some((e) => entries.has(e))) {
			if (segment.dels.some((e) => entries.has(e) && isActive(e))) {
				segment.dead = true;
			} else {
				const dels = segment.dels.filter((e) => !entries.has(e));
				segment.dels = dels.length ? dels : null;
			}
		}

		if (segment.dead) {
			if (last === undefined || !last.dead) {
				segment.text = "";
				segment.ins = null;
				segment.dels = null;
				segment.left = null;
				segment.right = null;
				result.push((last = segment));
			}

			continue;
		}

		if (segment.ins === null) {
			dropMarker();
			if (
				segment.dels === null &&
				last !== undefined &&
				last.ins === null &&
				last.dels === null &&
				!last.dead
			) {
				last.text += segment.text;
				last.end = segment.end;
				continue;
			}
		}

		result.push((last = segment));
	}

	dropMarker();
	return result;
}

/**
 * The change which `added` makes to this copy's document: from the
 * document as if it had not happened to the document with it.
 */
function changeOf(segments: Segment[], added: Entry): Edit {
	const insertSeq: S.Subseq = [];
	const deleteSeq: S.Subseq = [];
	let inserted = "";
	let deleted = "";
	for (const segment of segments) {
		const before = isVisible(segment, added);
		const after = isVisible(segment);
		if (after && !before) {
			S.pushSegment(insertSeq, segment.text.length, true);
			inserted += segment.text;
		} else if (before) {
			S.pushSegment(insertSeq, segment.text.length, false);
			S.pushSegment(deleteSeq, segment.text.length, !after);
			if (!after) {
				deleted += segment.text;
			}
		}
	}

	return new Edit(synthesize(insertSeq, inserted, deleteSeq, deleted));
}

/**
 * How many edits the log keeps as they are at least, and about how many go in
 * each packed block.
 */
const BLOCK = 1024;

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
export function createLog(id: string, value = ""): Log {
	return {
		id,
		value,
		length: value.length,
		clock: 0,
		packed: [],
		packAt: 2 * BLOCK,
		entries: [],
		order: [],
		sites: new Map(),
		heads: new Map(),
		waiting: [],
		version: new Map(),
		latest: new Map(),
		trimmed: new Map(),
		trimmedHeads: [],
		floor: new Map(),
		floorHeads: [],
		segments: plain(value),
		live: [],
		folded: new Map(),
		peers: new Map(),
		forgotten: new Set(),
		hold: null,
	};
}

/** A log for a new copy, from another copy's snapshot. */
export function joinLog(id: string, snapshot: StateSnapshot): Log {
	const log = createLog(id, snapshot.base);
	for (const other in snapshot.trimmed) {
		const clock = snapshot.trimmed[other];
		log.trimmed.set(other, clock);
		log.floor.set(other, clock);
		log.version.set(other, clock);
		log.clock = Math.max(log.clock, clock);
	}

	// An edit made on the base has seen its heads, and everything they had.
	log.trimmedHeads = snapshot.heads.slice();
	log.floorHeads = snapshot.heads.slice();
	for (const head of snapshot.heads) {
		log.heads.set(keyOf(head), head);
	}

	for (const message of snapshot.messages) {
		receiveMessage(log, message);
	}

	return log;
}

/** The document. */
export function readValue(log: Log): string {
	if (log.value === null) {
		let value = "";
		for (const segment of log.segments) {
			if (isVisible(segment)) {
				value += segment.text;
			}
		}

		log.value = value;
	}

	return log.value;
}

/** Adds an edit made on this copy, as written, and returns its message. */
export function addEdit(log: Log, edit: Edit): StateMessage {
	const length = edit.parts[edit.parts.length - 1];
	if (length !== log.length) {
		throw new Error(
			`Edit is for a document of length ${length}, but the document has length ${log.length}`,
		);
	}

	const message: StateMessage = {
		id: [log.clock + 1, log.id],
		parents: Array.from(log.heads.values()),
		edit: edit.parts.slice(),
	};
	checkFits(log, message, log.length);
	integrate(log, message);
	return message;
}

/**
 * Takes a message from another copy, and any waiting messages which it lets
 * in. Returns the change to the document, or null if there was none: the
 * message was a duplicate, or it is waiting for an edit it depends on.
 *
 * `onStep` is called with each message which goes in, in order, and the change
 * it makes. If one of them cannot go in, the rest still do, and then this
 * throws.
 */
export function receiveMessage(
	log: Log,
	message: StateMessage,
	onStep?: (message: StateMessage, change: Edit) => void,
): Edit | null {
	let change: Edit | null = null;
	admit(log, message, (next) => {
		const step = integrate(log, next);
		change = change ? change.compose(step) : step;
		onStep?.(next, step);
	}, () => log.length);
	return change;
}

/**
 * Calls `add` with a message, if it is new, once those it depends on are in
 * the log, and with any waiting messages which it lets in. Each is checked
 * first, before anything changes. One which cannot go in is dropped, and the
 * error thrown once the rest are in: a TrimmedError before any other, because
 * the copy has to start again.
 *
 * `length` gives the length of the document, if the log keeps it.
 */
function admit(
	log: Log,
	message: StateMessage,
	add: (message: StateMessage) => void,
	length?: () => number,
): void {
	checkMessage(message);
	if (hasEdit(log, message.id)) {
		return;
	}

	log.waiting.push(message);
	let error: unknown;
	for (let progress = true; progress;) {
		progress = false;
		for (let i = 0; i < log.waiting.length; i++) {
			const next = log.waiting[i];
			if (hasEdit(log, next.id)) {
				log.waiting.splice(i--, 1);
			} else if (next.parents.every((parent) => hasEdit(log, parent))) {
				log.waiting.splice(i--, 1);
				try {
					unpackFor(log, next.parents, next.revert);
					if (isTrimmed(log, next)) {
						throw new TrimmedError(next.id);
					}

					checkFits(log, next, length?.());
				} catch (err) {
					error = worse(error, err);
					continue;
				}

				add(next);
				progress = true;
			}
		}
	}

	if (error) {
		throw error;
	}
}

/** Which of two errors to throw: the first, but a TrimmedError before others. */
export function worse(a: unknown, b: unknown): unknown {
	return !a || (b instanceof TrimmedError && !(a instanceof TrimmedError))
		? b
		: a;
}

/** Whether the given parents are the latest edits: all of the log. */
function areHeads(log: Log, parents: EditId[]): boolean {
	return parents.length === log.heads.size &&
		parents.every((parent) => log.heads.has(keyOf(parent)));
}

/**
 * Throws unless a message fits the document its author had: an edit which is
 * for a document of that length and deletes the text which was there, or a
 * revert of edits its author had seen. Its parents must be in the log, and
 * what it needs unpacked.
 *
 * `length` is the length of the document now, if it is known.
 */
function checkFits(log: Log, message: StateMessage, length?: number): void {
	const {id, parents, edit, revert} = message;
	const fail = (): never => {
		throw new Error(
			`Edit ${id[0]}@${id[1]} does not fit the document it was made for`,
		);
	};
	if (revert) {
		const seen = new Entry(id, null, null, seenOf(log, id, parents));
		if (!revert.every(([clock, site]) => (seen.get(site) ?? 0) >= clock)) {
			fail();
		}

		return;
	}

	const parts = edit!;
	const expected = parts[parts.length - 1] as number;
	const direct = length !== undefined && areHeads(log, parents);
	const known = direct
		? length
		: parents.length === 1 ? entryOf(log, parents[0])?.length : undefined;
	if (known !== undefined) {
		if (known !== expected) {
			fail();
		} else if (parts.every((part, i) => i % 3 !== 1 || part === "")) {
			// Typing, which deletes nothing, needs no more.
			return;
		}
	}

	const seen = new Entry(id, null, null, seenOf(log, id, parents));
	if (!direct) {
		enlivenUnseen(log, seen);
	}

	let start = 0;
	let i = 0;
	for (const segment of log.segments) {
		if (!(direct ? isVisible(segment) : isVisibleIn(segment, seen))) {
			continue;
		}

		const {text} = segment;
		const end = start + text.length;
		for (; i < parts.length - 1; i += 3) {
			const at = parts[i] as number;
			const deleted = parts[i + 1] as string;
			const from = Math.max(at, start);
			const to = Math.min(at + deleted.length, end);
			if (
				from < to &&
				deleted.slice(from - at, to - at) !==
					text.slice(from - start, to - start)
			) {
				fail();
			} else if (at + deleted.length > end) {
				break;
			}
		}

		start = end;
	}

	if (start !== expected) {
		fail();
	}
}

/**
 * Whether the log has lost what it takes to integrate a message: an edit which
 * the author had not seen, or one which the message reverts. Packed edits which
 * it takes must have been unpacked.
 */
function isTrimmed(log: Log, {parents, revert}: StateMessage): boolean {
	return (
		!hasSeenFloor(log, parents) ||
		(revert ?? []).some((id) => hasEdit(log, id) && !entryOf(log, id))
	);
}

/**
 * Whether an edit with the given parents has seen everything before `entries`.
 *
 * Every entry has, because trimming and packing only go up to a checkpoint, so
 * an edit with an entry for a parent has too. One without has only if it
 * follows every one of the last edits before them.
 */
function hasSeenFloor(log: Log, parents: EditId[]): boolean {
	return (
		parents.some((parent) => entryOf(log, parent)) ||
		log.floorHeads.every(([clock, site]) =>
			parents.some((parent) => parent[0] === clock && parent[1] === site))
	);
}

/** Whether the edit with the given id is in the log, or was trimmed from it. */
export function hasEdit(log: Log, id: EditId): boolean {
	return !!entryOf(log, id) || id[0] <= (log.floor.get(id[1]) ?? 0);
}

/** The number of edits in the log. */
export function countEdits(log: Log): number {
	return log.packed.reduce((sum, block) => sum + block.count, 0) +
		log.entries.length;
}

/**
 * The document as a base and the messages since. Each part is plain data,
 * which stores as rows: a base for each version trimmed to, and a message
 * for each edit.
 */
export function snapshotLog(log: Log): StateSnapshot {
	// The document before the log, from the changes the edits in it made
	// here, in the order they were integrated.
	let base = readValue(log);
	const packed = log.packed.map(readBlock);
	const applied = [
		...packed.flatMap((block) => block.applied),
		...log.order.map((entry) => entry.applied),
	];
	if (applied.length) {
		// In pairs, then pairs of those: one after another would go over all of
		// the changes so far for each edit.
		let changes = applied.map((parts) => new Edit(parts));
		while (changes.length > 1) {
			const composed: Edit[] = [];
			for (let i = 0; i < changes.length; i += 2) {
				composed.push(
					i + 1 < changes.length
						? changes[i].compose(changes[i + 1])
						: changes[i],
				);
			}

			changes = composed;
		}

		base = unapply(changes[0], base);
	}

	return {
		base,
		trimmed: Object.fromEntries(log.trimmed),
		heads: log.trimmedHeads.slice(),
		messages: [
			...packed.flatMap((block) => block.messages),
			...messagesOf(log.entries, log.floor),
			...log.waiting,
		],
	};
}

/** Throws a TrimmedError if a version lacks an edit which was trimmed. */
function checkTrimmed(
	trimmed: Map<string, number>,
	version: StateVersion,
): void {
	for (const [site, clock] of trimmed) {
		if (clockIn(version, site) < clock) {
			throw new TrimmedError([
				clock,
				site,
			], "is not in the version, and this copy has trimmed it");
		}
	}
}

/** The messages for the edits in the log which a version lacks. */
export function messagesSince(log: Log, version: StateVersion): StateMessage[] {
	checkTrimmed(log.trimmed, version);
	const lacks = ([clock, site]: EditId): boolean =>
		clockIn(version, site) < clock;

	// Only the blocks from the first which holds an edit it lacks.
	let first = log.packed.length;
	for (let {floor} = log; first > 0; {floor} = log.packed[first]) {
		if (![...floor].some(([site, clock]) => lacks([clock, site]))) {
			break;
		}

		first--;
	}

	return [
		...log.packed.slice(first).flatMap((block) => readBlock(block).messages),
		...messagesOf(log.entries, log.floor),
		...log.waiting,
	].filter((message) => lacks(message.id));
}

/**
 * The messages which carried the given entries, a run of the log. `floor` is
 * the highest clock of each copy's edits before them.
 */
function messagesOf(
	entries: Entry[],
	floor: Map<string, number>,
): StateMessage[] {
	// The previous edit from each copy, for entries which leave it implied. The
	// log holds each copy's edits in order, so it is the last one passed.
	const previous = new Map<string, EditId>();
	for (const [site, clock] of floor) {
		previous.set(site, [clock, site]);
	}

	return entries.map((entry) => {
		const parents = entry.parents ?? [previous.get(entry.id[1])!];
		previous.set(entry.id[1], entry.id);
		return {
			id: entry.id,
			parents,
			...(entry.edit
				? {edit: entry.edit.slice()}
				: {revert: entry.reverts!.map((target) => target.id)}),
		};
	});
}

/**
 * Packs the start of the log, once there is enough of it which nothing needs.
 */
function pack(log: Log): void {
	if (log.entries.length < log.packAt) {
		return;
	}

	let k = log.entries.length - BLOCK;
	const live = log.entries.findIndex((entry) => entry.live);
	if (live !== -1) {
		k = Math.min(k, live);
	}

	k = closedBefore(log, k);
	const entries = log.entries.slice(0, k);
	const order = log.order.slice(0, k);
	let block: Block | undefined;
	// Few edits are not worth a block. There will be more by the next time.
	if (k >= BLOCK / 2) {
		const positions = new Map(entries.map((entry, i) => [entry, i]));
		const isInOrder = order.every((entry, i) => entry === entries[i]);
		try {
			block = {
				count: k,
				messages: encodeMessages(messagesOf(entries, log.floor)),
				order: isInOrder
					? null
					: Uint32Array.from(order, (entry) => positions.get(entry)!),
				applied: order.every((entry) =>
					entry.edit !== null && isSame(entry.edit, entry.applied))
					? null
					: encodeMessages(
						order.map((entry, i) => ({
							id: [i + 1, ""],
							parents: i ? [[i, ""]] : [],
							edit: entry.applied,
						})),
					),
				floor: log.floor,
				floorHeads: log.floorHeads,
			};
		} catch (_err) {
			// The format is stricter than the log about what an edit can be. One it
			// cannot write stays as it is.
		}
	}

	if (block) {
		detach(log, k);
		log.packed.push(block);
	}

	log.packAt = log.entries.length + BLOCK;
}

function isSame(a: Array<string | number>, b: Array<string | number>): boolean {
	return a === b ||
		(a.length === b.length && a.every((part, i) => part === b[i]));
}

/** What is in a block: its messages, and their changes as they came. */
function readBlock(block: Block): {
	messages: StateMessage[];
	applied: Array<Array<string | number>>;
} {
	const messages = decodeMessages(block.messages);
	return {
		messages,
		applied: block.applied
			? decodeMessages(block.applied).map((message) => message.edit!)
			: Array.from(messages, (_, i) =>
				messages[block.order ? block.order[i] : i].edit!),
	};
}

/** Puts the edits of the last block back at the start of `entries`. */
function unpack(log: Log): void {
	const block = log.packed.pop()!;
	const {messages, applied} = readBlock(block);
	const {entries: after, sites: sitesAfter} = log;
	log.floor = block.floor;
	log.floorHeads = block.floorHeads;
	log.entries = [];
	log.sites = new Map();
	for (const message of messages) {
		const entry = createEntry(log, message);
		entry.live = false;
		log.entries.push(entry);
		const own = log.sites.get(entry.id[1]);
		if (own) {
			own.push(entry);
		} else {
			log.sites.set(entry.id[1], [entry]);
		}

		if (message.revert) {
			link(log, entry, message.revert);
		}
	}

	const order = applied.map((parts, i) => {
		const entry = log.entries[block.order ? block.order[i] : i];
		entry.applied = parts;
		return entry;
	});
	log.order = order.concat(log.order);
	log.entries = log.entries.concat(after);

	// None of them is live. The log may have been rebuilt without them since.
	for (const [site, own] of log.sites) {
		const [clock] = own[own.length - 1].id;
		log.folded.set(site, Math.max(log.folded.get(site) ?? 0, clock));
	}

	for (const [site, own] of sitesAfter) {
		log.sites.set(site, (log.sites.get(site) ?? []).concat(own));
	}

	log.packAt = log.entries.length + BLOCK;
}

/**
 * Unpacks what it takes to place an edit with the given parents, and to revert
 * the edits with the given ids.
 */
function unpackFor(log: Log, parents: EditId[], reverts: EditId[] = []): void {
	while (
		log.packed.length &&
		(!hasSeenFloor(log, parents) || reverts.some(
			([clock, site]) =>
				clock <= (log.floor.get(site) ?? 0) &&
				clock > (log.trimmed.get(site) ?? 0),
		))
	) {
		unpack(log);
	}
}

/**
 * Discards the start of the log, which no message still to come can be
 * concurrent with, and nothing at or after `keep`. See EditableState.trim().
 * Returns the number of edits discarded.
 */
export function trimLog(
	log: Log,
	versions: Record<string, StateVersion>,
	keep?: EditId,
): number {
	// For each other copy, what it is known to have integrated.
	const known = new Map<string, Map<string, number>>();
	for (const [site, seen] of log.latest) {
		if (site !== log.id) {
			known.set(site, new Map(seen));
		}
	}

	// A copy known only from the snapshot this one joined from may have seen
	// none of it.
	for (const site of log.version.keys()) {
		if (site !== log.id && !known.has(site) && !log.forgotten.has(site)) {
			known.set(site, new Map());
		}
	}

	for (const site in versions) {
		if (site === log.id) {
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
		if (clockIn(report, site) <= (log.version.get(site) ?? 0)) {
			for (const other in report) {
				if ((covered.get(other) ?? 0) < report[other]) {
					covered.set(other, report[other]);
				}
			}
		}
	}

	// Packed edits go a block at a time, once all of a block can.
	let count = 0;
	while (log.packed.length) {
		const next = log.packed[1] as Block | undefined;
		const floor = next ? next.floor : log.floor;
		if (
			(keep && keep[0] <= Math.max(...floor.values())) ||
			Array.from(known.values()).some((covered) =>
				Array.from(floor).some(([site, clock]) =>
					(covered.get(site) ?? 0) < clock))
		) {
			break;
		}

		count += log.packed.shift()!.count;
		log.trimmed = new Map(floor);
		log.trimmedHeads = next ? next.floorHeads : log.floorHeads;
	}

	let k = 0;
	while (!log.packed.length && k < log.entries.length) {
		if (keep && compareIds(log.entries[k].id, keep) >= 0) {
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

			return entry.revertedBy === null || entry.revertedBy.every(isEverywhere);
		};

		if (!isEverywhere(log.entries[k])) {
			break;
		}

		k++;
	}

	k = closedBefore(log, k);
	if (k) {
		detach(log, k);
		log.trimmed = new Map(log.floor);
		log.trimmedHeads = log.floorHeads;
	}

	if (k + count) {
		for (const peer of log.peers.values()) {
			peer.unseen = countUnseen(log, peer.seen);
		}
	}

	return k + count;
}

/**
 * The latest position at or before `k` which the log can be cut at: a
 * checkpoint, with no edit before it which one after it reverts, since a
 * revert could not be replayed without its edit.
 */
function closedBefore(log: Log, k: number): number {
	for (let cut = -1; cut !== k;) {
		cut = k = checkpointBefore(log, k);
		for (let i = 0; i < k; i++) {
			if (revertedAfter(log, log.entries[i], k)) {
				k = i;
				break;
			}
		}
	}

	return k;
}

/**
 * Takes the first `k` edits off the start of `entries`, which every edit still
 * to come must have seen, or be sure to have unpacked first.
 */
function detach(log: Log, k: number): void {
	// None of them needs to stay live.
	const folding = new Set<Entry>();
	const heads = new Map(log.floorHeads.map((head) => [keyOf(head), head]));
	const floor = new Map(log.floor);
	const counts = new Map<string, number>();
	for (const entry of log.entries.splice(0, k)) {
		const [clock, site] = entry.id;
		for (const parent of entry.parents ??
			[[floor.get(site)!, site] as EditId]) {
			heads.delete(keyOf(parent));
		}

		heads.set(keyOf(entry.id), entry.id);
		floor.set(site, clock);
		counts.set(site, (counts.get(site) ?? 0) + 1);
		log.hold?.entries.delete(entry);
		if (entry.live) {
			entry.live = false;
			folding.add(entry);
		}
	}

	// The log holds a copy's edits in order, so these are its first.
	for (const [site, count] of counts) {
		const entries = log.sites.get(site)!.slice(count);
		if (entries.length) {
			log.sites.set(site, entries);
		} else {
			log.sites.delete(site);
		}
	}

	log.floor = floor;
	log.floorHeads = Array.from(heads.values());

	// A checkpoint splits the edits by when they arrived as well.
	log.order = log.order.slice(k);
	if (folding.size) {
		log.live = log.live.filter((entry) => entry.live);
		log.segments = fold(log.segments, folding);
	}
}

/**
 * Where a selection in another copy's document is in this one, or undefined if
 * this copy has yet to receive some edit which that one had seen.
 */
export function placeSelection(log: Log, {
	id,
	parents,
	selection,
}: StatePresence): StatePresence["selection"] |
	undefined {
	if (!parents.every((parent) => hasEdit(log, parent))) {
		return undefined;
	} else if (!selection) {
		return null;
	}

	unpackFor(log, parents);
	const seen = new Map(log.floor);
	for (const parent of parents) {
		for (const [site, clock] of entryOf(log, parent) ?? []) {
			seen.set(site, Math.max(seen.get(site) ?? 0, clock));
		}
	}

	// It says what its copy has seen, as an edit from there would.
	const unseen = countUnseen(log, seen);
	if (id !== log.id) {
		const limit = log.peers.get(id)?.limit ?? MIN_LIMIT;
		log.peers.set(id, {seen, unseen, limit: Math.max(limit, 2 * unseen)});
	}

	enlivenUnseen(log, seen);

	const {start, end, direction} = selection;
	if (start === end) {
		const index = placeIndex(log, seen, start, false);
		return {start: index, end: index, direction};
	}

	// Text which others put at either end of a range stays outside it.
	const from = placeIndex(log, seen, start, true);
	const to = Math.max(from, placeIndex(log, seen, end, false));
	return {start: from, end: to, direction};
}

/**
 * Where an index in the document of an author who had seen `seen` is in this
 * copy's: behind the character on its left there, or if `after` is true, in
 * front of the one on its right.
 */
function placeIndex(
	log: Log,
	seen: Seen,
	index: number,
	after: boolean,
): number {
	let result = 0;
	if (index === 0 && !after) {
		return result;
	}

	for (const segment of log.segments) {
		const {length} = segment.text;
		const visible = isVisible(segment);
		if (isVisibleIn(segment, seen)) {
			if (after ? index < length : index <= length) {
				return result + (visible ? index : 0);
			}

			index -= length;
		}

		result += visible ? length : 0;
	}

	return result;
}

const _log = Symbol.for("Review._log");
const _cursor = Symbol.for("Review._cursor");
const _add = Symbol.for("Review._add");
const _seen = Symbol.for("Review._seen");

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
export class Review {
	/**
	 * Every edit, in an order in which each comes after all it had seen. One
	 * which is received late can go between others.
	 */
	messages: StateMessage[];
	declare [_log]: Log;
	declare [_cursor]: Cursor;

	constructor(log: Log) {
		const {base, messages} = snapshotLog(log);
		messages.length -= log.waiting.length;
		this.messages = [];

		// All of it stays live, so every character says which edits it is from.
		const all = createLog(log.id, base);
		all.trimmed = new Map(log.trimmed);
		all.floor = all.trimmed;
		all.version = new Map(log.trimmed);
		all.trimmedHeads = log.trimmedHeads.slice();
		all.floorHeads = all.trimmedHeads;
		for (const head of all.trimmedHeads) {
			all.heads.set(keyOf(head), head);
		}

		this[_log] = all;
		this[_cursor] = {index: 0, length: 0};
		for (const message of messages) {
			this[_add](message);
		}

		for (const message of log.waiting) {
			this.receive(message);
		}
	}

	/** The latest version it has: that of the state, if nothing is missing. */
	get version(): StateVersion {
		return Object.fromEntries(this[_log].version);
	}

	/**
	 * Takes in an edit made since, to keep a page up to date without replaying
	 * the history: any message which the state sends or receives. As for a
	 * state, they can come in any order and more than once, and one which
	 * depends on an edit still to come waits for it.
	 */
	receive(message: StateMessage): void {
		admit(this[_log], message, (next) => this[_add](next));
	}

	/** The text as of a version. */
	read(version: StateVersion): string {
		const seen = this[_seen](version);
		let text = "";
		for (const segment of this[_log].segments) {
			if (isVisibleIn(segment, seen)) {
				text += segment.text;
			}
		}

		return text;
	}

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
	compare(
		from?: StateVersion,
		to?: StateVersion,
		{gone = false}: {gone?: boolean} = {},
	): ReviewSpan[] {
		const before = from ? this[_seen](from) : this[_log].trimmed;
		const after = to ? this[_seen](to) : this[_log].version;
		const spans: ReviewSpan[] = [];
		let start = 0;
		for (const segment of this[_log].segments) {
			const was = isVisibleIn(segment, before);
			const is = isVisibleIn(segment, after);
			const id = segment.ins && segment.ins.id;
			let change: ReviewSpan["change"] = null;
			let by: EditId[] = [];
			if (was !== is) {
				change = is ? "insert" : "delete";
				by = causesOf(segment, before, after);
			} else if (!is) {
				if (
					!gone ||
					!segment.ins ||
					hasSeen(before, segment.ins) ||
					!hasSeen(after, segment.ins)
				) {
					continue;
				}

				change = "gone";
				by = [
					segment.ins,
					...segment.ins.revertedBy ?? [],
					...segment.dels ?? [],
				]
					.filter(
						(entry) =>
							entry === segment.ins ||
						(hasSeen(after, entry) && isActiveIn(entry, after)),
					)
					.map((entry) => entry.id)
					.sort(compareIds);
			}

			const last = spans[spans.length - 1];
			if (
				last &&
				last.change === change &&
				isSameId(last.id, id) &&
				last.by.length === by.length &&
				last.by.every((cause, i) => isSameId(cause, by[i]))
			) {
				last.text += segment.text;
			} else {
				spans.push({text: segment.text, start, change, id, by});
			}

			if (change !== "gone") {
				start += segment.text.length;
			}
		}

		return spans;
	}

	[_add](message: StateMessage): void {
		const log = this[_log];
		const {id, parents, revert} = message;
		const entry = createEntry(log, message);
		const direct = areHeads(log, parents);
		if (revert) {
			link(log, entry, revert);
		} else {
			lift(
				log.segments,
				entry,
				direct,
				undefined,
				direct ? this[_cursor] : undefined,
			);
		}

		if (revert || !direct) {
			this[_cursor] = {index: 0, length: 0};
		}

		let position = log.entries.length;
		while (position && compareIds(log.entries[position - 1].id, id) > 0) {
			position--;
		}

		log.entries.splice(position, 0, entry);
		this.messages.splice(position, 0, message);
		const own = log.sites.get(id[1]);
		if (own) {
			own.push(entry);
		} else {
			log.sites.set(id[1], [entry]);
		}

		for (const parent of parents) {
			log.heads.delete(keyOf(parent));
		}

		log.heads.set(keyOf(id), id);
		log.version.set(id[1], id[0]);
	}

	[_seen](version: StateVersion): Seen {
		checkTrimmed(this[_log].trimmed, version);
		return new Map(Object.entries(version));
	}
}

function isSameId(a: EditId | null, b: EditId | null): boolean {
	return a === b || (!!a && !!b && compareIds(a, b) === 0);
}

/** The edits which `after` has and `before` lacks that show or hide a run. */
function causesOf(segment: Segment, before: Seen, after: Seen): EditId[] {
	const causes = new Map<string, EditId>();
	const isIn = (entry: Entry, seen: Seen): boolean =>
		hasSeen(seen, entry) && isActiveIn(entry, seen);
	const add = (entry: Entry): void => {
		if (isIn(entry, before) === isIn(entry, after)) {
			return;
		} else if (hasSeen(before, entry) !== hasSeen(after, entry)) {
			causes.set(keyOf(entry.id), entry.id);
		} else {
			// Something took it back, or took back what had.
			entry.revertedBy!.forEach(add);
		}
	};

	if (segment.ins) {
		add(segment.ins);
	}

	segment.dels?.forEach(add);
	return Array.from(causes.values()).sort(compareIds);
}

/** Stops waiting for a copy which has left for good. */
export function forgetCopy(log: Log, id: string): void {
	log.latest.delete(id);
	log.peers.delete(id);
	log.forgotten.add(id);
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
export function revertEdits(
	log: Log,
	ids: EditId[],
	change?: Edit,
): {message: StateMessage; edit: Edit} | null {
	unpackFor(log, Array.from(log.heads.values()), ids);
	const known = change !== undefined && !log.live.length;
	if (known) {
		if (
			!change.operations().some((op) => op.type !== "retain") ||
			!ids.some((id) => entryOf(log, id))
		) {
			return null;
		}
	} else if (!reverting(log, ids)) {
		return null;
	}

	const message: StateMessage = {
		id: [log.clock + 1, log.id],
		parents: Array.from(log.heads.values()),
		revert: ids.filter((id) => entryOf(log, id)),
	};
	const edit = integrate(log, message, known ? change : undefined);
	return {message, edit};
}

/**
 * The change which reverting the given edits would make, without making
 * it, or null if there is nothing left of them to take back.
 */
export function reverting(log: Log, ids: EditId[]): Edit | null {
	unpackFor(log, Array.from(log.heads.values()), ids);
	const targets: Entry[] = [];
	for (const id of ids) {
		const entry = entryOf(log, id);
		if (entry && !targets.includes(entry)) {
			targets.push(entry);
		}
	}

	if (!targets.length) {
		return null;
	}

	holdFor(log, targets);
	// A revert which is not in the log, linked to its targets for now.
	const probe = new Entry([log.clock + 1, log.id], [], null, new Map());
	link(log, probe, targets.map((target) => target.id));
	try {
		const change = changeOf(log.segments, probe);
		return change.parts.length > 1 ? change : null;
	} finally {
		for (const target of targets) {
			const others = target.revertedBy!.filter((other) => other !== probe);
			target.revertedBy = others.length ? others : null;
		}
	}
}

/** Whether a revert of `entry`, or of one of its reverts, is at or after `k`. */
function revertedAfter(log: Log, entry: Entry, k: number): boolean {
	if (entry.revertedBy !== null) {
		for (const revert of entry.revertedBy) {
			if (indexOf(log, revert.id) >= k || revertedAfter(log, revert, k)) {
				return true;
			}
		}
	}

	return false;
}

/** Records that `entry` reverts the edits with the given ids. */
function link(log: Log, entry: Entry, ids: EditId[]): void {
	const targets: Entry[] = [];
	for (const id of ids) {
		const target = entryOf(log, id);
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
 * Makes sure every edit which a revert of `targets` can bring into effect or
 * out of it is live, along with those around them, for the next revert.
 */
function holdFor(log: Log, targets: Entry[]): void {
	const affected = closure(targets);
	if (Array.from(affected).every((entry) => entry.live)) {
		if (log.hold) {
			log.hold.idle = 0;
		}

		return;
	}

	const size = log.hold ? log.hold.size * 2 : MIN_HOLD;
	const entries = new Set(affected);
	for (const entry of affected) {
		const i = indexOf(log, entry.id);
		const end = Math.min(log.entries.length, i + size + 1);
		for (let j = Math.max(0, i - size); j < end; j++) {
			entries.add(log.entries[j]);
		}
	}

	// To revert a revert, as redo does, it has to be live too, with its own
	// targets, which come before it.
	for (const entry of log.entries) {
		if (entry.reverts !== null && entry.reverts.some((e) => entries.has(e))) {
			for (const other of closure([entry])) {
				entries.add(other);
			}
		}
	}

	log.hold = {size, entries, idle: 0};
	enliven(log, entries);
}

/** Makes the given edits live, by rebuilding the union string if need be. */
function enliven(log: Log, entries: Set<Entry>): void {
	let first: Entry | undefined;
	let covered = true;
	for (const entry of entries) {
		covered &&= entry.live;
		if (!first || compareIds(entry.id, first.id) < 0) {
			first = entry;
		}
	}

	// The rebuilt union string starts as plain text, so it has to start
	// before every one of the edits, live or not.
	if (!covered) {
		refresh(log, indexOf(log, first!.id), (entry) => entries.has(entry));
	}
}

/**
 * Makes every edit live which an author with this `seen` had not seen, so that
 * the union string has the document it had.
 */
function enlivenUnseen(log: Log, seen: Seen): void {
	if (isStale(log, seen)) {
		const entries: Entry[] = [];
		for (const [site, own] of log.sites) {
			entries.push(...own.slice(indexAfter(own, seen.get(site) ?? 0)));
		}

		enliven(log, closure(entries));
	}
}

/**
 * The latest checkpoint at or before `k` from which every revert in the
 * log after it can be replayed: the edits whose being in effect it changes
 * come after it too.
 */
function windowStart(log: Log, k: number): number {
	for (;;) {
		let earliest = k;
		for (let i = k; i < log.entries.length; i++) {
			const entry = log.entries[i];
			if (entry.reverts !== null) {
				for (const target of closure(entry.reverts)) {
					earliest = Math.min(earliest, indexOf(log, target.id));
				}
			}
		}

		if (earliest >= k) {
			return k;
		}

		k = checkpointBefore(log, earliest);
	}
}

/**
 * What an edit with the given parents has seen: everything they had seen,
 * and everything before `entries`, which `unpackFor` makes sure of.
 */
function seenOf(log: Log, id: EditId, parents: EditId[]): Map<string, number> {
	// The usual case, typing: the edit's only parent is the last edit from
	// the same copy, so it has seen what that one had, and that edit.
	if (parents.length === 1 && parents[0][1] === id[1]) {
		const parent = entryOf(log, parents[0]);
		if (parent) {
			let covered = true;
			for (const [site, clock] of log.floor) {
				if ((parent.get(site) ?? 0) < clock) {
					covered = false;
					break;
				}
			}

			if (covered) {
				return parent.base;
			}
		}
	}

	const seen = new Map(log.floor);
	for (const parent of parents) {
		const entry = entryOf(log, parent);
		if (!entry) {
			continue;
		}

		for (const [site, clock] of entry) {
			if ((seen.get(site) ?? 0) < clock) {
				seen.set(site, clock);
			}
		}
	}

	seen.delete(id[1]);
	return seen;
}

/** An entry for a message which follows those in the log from its copy. */
function createEntry(log: Log, {id, parents, edit}: StateMessage): Entry {
	const own = log.sites.get(id[1]);
	const last = own ? own[own.length - 1].id[0] : log.floor.get(id[1]);
	const implied =
		parents.length === 1 && parents[0][0] === last && parents[0][1] === id[1];
	return new Entry(
		id,
		implied ? null : parents,
		edit ? new Edit(edit).parts : null,
		seenOf(log, id, parents),
	);
}

function integrate(log: Log, message: StateMessage, known?: Edit): Edit {
	const {id, parents} = message;
	if (message.revert && !known) {
		holdFor(
			log,
			message.revert.map((target) => entryOf(log, target)).filter((e) => !!e),
		);
	}

	const entry = createEntry(log, message);

	// An edit whose parents are exactly this copy's heads has seen
	// everything here, and its id is greater than all of them.
	const direct = areHeads(log, parents);

	let position = log.entries.length;
	while (position > 0 && compareIds(log.entries[position - 1].id, id) > 0) {
		position--;
	}

	log.entries.splice(position, 0, entry);
	for (const parent of parents) {
		log.heads.delete(keyOf(parent));
	}

	log.heads.set(keyOf(id), id);
	log.version.set(id[1], id[0]);
	log.latest.set(id[1], entry);
	log.forgotten.delete(id[1]);
	log.clock = Math.max(log.clock, id[0]);
	let entries = log.sites.get(id[1]);
	if (!entries) {
		log.sites.set(id[1], (entries = []));
	}

	// A site's edits arrive in order, because each has seen the last.
	entries.push(entry);

	// Every other site's latest edit had not seen this one.
	const unseen = direct ? 0 : countUnseen(log, entry);
	for (const [site, peer] of log.peers) {
		if (site !== id[1]) {
			peer.unseen++;
		}
	}

	if (id[1] !== log.id) {
		// A site which is this far behind is likely to stay so for a while,
		// so let it fall twice as far behind before folding without it.
		const peer = log.peers.get(id[1]);
		if (peer) {
			peer.seen = entry;
			peer.unseen = unseen;
			peer.limit = Math.max(peer.limit, 2 * unseen);
		} else {
			log.peers.set(id[1], {
				seen: entry,
				unseen,
				limit: Math.max(MIN_LIMIT, 2 * unseen),
			});
		}
	}

	if (message.revert) {
		link(log, entry, message.revert);
	}

	let change: Edit;
	if (known) {
		// Nothing is live, so the union string is the document, apart from
		// where deleted text was: the change applies to it as it stands,
		// and the revert is folded at once.
		const applied = new Entry(id, parents, known.parts, entry.base);
		lift(log.segments, applied, true);
		log.segments = fold(log.segments, new Set([applied]));
		change = known;
		entry.live = false;
		if ((log.folded.get(id[1]) ?? 0) < id[0]) {
			log.folded.set(id[1], id[0]);
		}
	} else if (entry.reverts !== null) {
		change = changeOf(log.segments, entry);
		log.live.push(entry);
	} else if (direct) {
		lift(log.segments, entry, true);
		change = new Edit(entry.edit!);
		log.live.push(entry);
	} else if (isStale(log, entry)) {
		change = replay(log, position, entry);
	} else {
		change = lift(log.segments, entry, false, log.length)!;
		log.live.push(entry);
	}

	entry.applied = change.parts;
	log.order.push(entry);
	log.value = null;
	log.length = lengthAfter(change.parts);
	if (direct) {
		entry.length = log.length;
	}

	const {hold} = log;
	if (hold && !message.revert && ++hold.idle > hold.size) {
		log.hold = null;
	} else if (hold && entry.live) {
		// The next revert may be of this one: a redo, or an undo of what was
		// typed since the last.
		hold.entries.add(entry);
		for (const oldest of hold.entries) {
			if (hold.entries.size <= MAX_HOLD * hold.size) {
				break;
			}

			hold.entries.delete(oldest);
		}
	}

	settle(log);
	pack(log);
	return change;
}

/** The number of edits in the log which an edit with this `seen` has not seen. */
function countUnseen(log: Log, seen: Seen): number {
	let count = 0;
	for (const [site, entries] of log.sites) {
		count += entries.length - indexAfter(entries, seen.get(site) ?? 0);
	}

	// Of a packed block, only whether it has seen all of it.
	for (let i = 0; i < log.packed.length; i++) {
		const floor = log.packed[i + 1]?.floor ?? log.floor;
		if (Array.from(floor).some(([site, clock]) =>
			(seen.get(site) ?? 0) < clock)) {
			count += log.packed[i].count;
		}
	}

	return count;
}

/** Whether an author with this `seen` had not seen an edit which has been folded. */
function isStale(log: Log, seen: Seen): boolean {
	for (const [site, clock] of log.folded) {
		if ((seen.get(site) ?? 0) < clock) {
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
function pinnedTest(log: Log): (entry: Entry) => boolean {
	const peers: Peer[] = [];
	for (const peer of log.peers.values()) {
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
function settle(log: Log): void {
	if (!log.live.length) {
		return;
	}

	const pinned = pinnedTest(log);
	// An edit which has been reverted can be folded, fixing whether it is
	// in effect, once no copy could still be missing a revert of it.
	const settled = (entry: Entry): boolean =>
		(!entry.live || !(pinned(entry) || log.hold?.entries.has(entry))) &&
		(entry.revertedBy === null || entry.revertedBy.every(settled));
	const folding = new Set<Entry>();
	for (const entry of log.live) {
		if (settled(entry)) {
			const [clock, site] = entry.id;
			entry.live = false;
			folding.add(entry);
			if ((log.folded.get(site) ?? 0) < clock) {
				log.folded.set(site, clock);
			}
		}
	}

	if (folding.size) {
		log.live = log.live.filter((entry) => entry.live);
		log.segments = fold(log.segments, folding);
	}
}

/** The entry in the log with the given id, if there is one. */
function entryOf(log: Log, id: EditId): Entry | undefined {
	const entry = log.entries[indexOf(log, id)];
	return entry && entry.id[0] === id[0] && entry.id[1] === id[1]
		? entry
		: undefined;
}

/** The position in the log of the edit with the given id, or where it would go. */
function indexOf(log: Log, id: EditId): number {
	let low = 0;
	let high = log.entries.length;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (compareIds(log.entries[mid].id, id) < 0) {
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
function checkpointBefore(log: Log, position: number): number {
	// The earliest entry which some entry at or after `k` has not seen.
	let first: Entry | undefined;
	let k = position;
	let scanned = log.entries.length;
	for (;;) {
		for (let i = scanned - 1; i >= k; i--) {
			const entry = log.entries[i];
			for (const [site, entries] of log.sites) {
				const other = entries[indexAfter(entries, entry.get(site) ?? 0)];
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
		const next = indexOf(log, first.id);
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
function rebuild(
	log: Log,
	k: number,
	keep: (entry: Entry) => boolean,
	added?: Entry,
	left?: Entry[],
): Segment[] {
	const window = log.entries.slice(k);
	const size = window.length;

	// A checkpoint splits the edits by when they arrived as well, so the
	// edits after it are the last to have changed the document.
	let text = readValue(log);
	for (let i = 1, n = size - (added ? 1 : 0); i <= n; i++) {
		text = unapply(new Edit(log.order[log.order.length - i].applied), text);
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
			floors[i] = Math.min(floors[i + 1], window[i].get(site) ?? 0);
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

	let segments = plain(text);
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
function replay(log: Log, position: number, added: Entry): Edit {
	refresh(log, position, (entry) => entry === added, added);
	return changeOf(log.segments, added);
}

/**
 * Rebuilds the union string from a checkpoint at or before `position`, with
 * the edits which `keep` picks live, and those which are kept live anyway.
 * `added` is as for `rebuild`.
 */
function refresh(
	log: Log,
	position: number,
	keep: (entry: Entry) => boolean,
	added?: Entry,
): void {
	const pinned = pinnedTest(log);
	const k = windowStart(log, checkpointBefore(log, position));
	const left: Entry[] = [];
	const isKept = (entry: Entry): boolean =>
		keep(entry) || pinned(entry) || !!log.hold?.entries.has(entry);
	log.segments = rebuild(log, k, isKept, added, left);
	const waiting = new Set(left);

	// Live edits from before the checkpoint are not in the rebuilt string.
	for (const entry of log.live) {
		entry.live = false;
	}

	log.live = [];
	for (let i = k; i < log.entries.length; i++) {
		const entry = log.entries[i];
		if (isKept(entry) || waiting.has(entry)) {
			entry.live = true;
			log.live.push(entry);
		}
	}

	log.folded.clear();
	for (const [site, entries] of log.sites) {
		for (let i = entries.length - 1; i >= 0; i--) {
			if (!entries[i].live) {
				log.folded.set(site, entries[i].id[0]);
				break;
			}
		}
	}
}
