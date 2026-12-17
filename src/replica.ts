import {Edit, Subseq as S, synthesize} from "./edit.js";

const _value = Symbol.for("Replica._value");
const _length = Symbol.for("Replica._length");
const _clock = Symbol.for("Replica._clock");
const _log = Symbol.for("Replica._log");
const _order = Symbol.for("Replica._order");
const _sites = Symbol.for("Replica._sites");
const _entry = Symbol.for("Replica._entry");
const _link = Symbol.for("Replica._link");
const _segmentsFor = Symbol.for("Replica._segmentsFor");
const _windowStart = Symbol.for("Replica._windowStart");
const _revertedAfter = Symbol.for("Replica._revertedAfter");
const _preview = Symbol.for("Replica._preview");
const _adopt = Symbol.for("Replica._adopt");
const _heads = Symbol.for("Replica._heads");
const _waiting = Symbol.for("Replica._waiting");
const _version = Symbol.for("Replica._version");
const _latest = Symbol.for("Replica._latest");
const _trimmed = Symbol.for("Replica._trimmed");
const _segments = Symbol.for("Replica._segments");
const _live = Symbol.for("Replica._live");
const _folded = Symbol.for("Replica._folded");
const _peers = Symbol.for("Replica._peers");
const _seenOf = Symbol.for("Replica._seenOf");
const _integrate = Symbol.for("Replica._integrate");
const _countUnseen = Symbol.for("Replica._countUnseen");
const _isStale = Symbol.for("Replica._isStale");
const _pinned = Symbol.for("Replica._pinned");
const _settle = Symbol.for("Replica._settle");
const _indexOf = Symbol.for("Replica._indexOf");
const _checkpointBefore = Symbol.for("Replica._checkpointBefore");
const _rebuild = Symbol.for("Replica._rebuild");
const _replay = Symbol.for("Replica._replay");

/**
 * Identifies an edit. Edits are ordered by clock, then by site. The clock is
 * a Lamport clock: an edit's clock is greater than that of every edit its
 * author had seen.
 */
export type ReplicaId = [clock: number, site: string];

/** What one replica sends another for each edit. Safe to pass through JSON. */
export interface ReplicaMessage {
	id: ReplicaId;

	/**
	 * The latest edits the author had seen when making this one. Everything
	 * those edits had seen is implied, so this is usually a single id.
	 */
	parents: ReplicaId[];

	/** The parts of an Edit against the author's document at the time. */
	edit?: Array<string | number>;

	/**
	 * For a revert, which has no `edit`: the edits it reverts. Reverting an edit
	 * takes back its effect where its characters are now: what it inserted is
	 * hidden, and what it deleted comes back, unless another edit deleted it
	 * too. Reverting a revert redoes the edits it had reverted.
	 */
	revert?: ReplicaId[];
}

/**
 * For each site, the highest clock of the edits from that site which a
 * replica has integrated. A replica integrates each site's edits in order, so
 * this says exactly which edits it has. Safe to pass through JSON.
 */
export type ReplicaVersion = Record<string, number>;

/**
 * The state of a replica, from which a new replica can start without the
 * edits before it. Safe to pass through JSON.
 */
export interface ReplicaSnapshot {
	value: string;
	clock: number;

	/** The edits discarded by `trim()`, as a version. */
	trimmed: ReplicaVersion;

	/** For each site, what the latest edit from it had seen. */
	latest: Record<string, ReplicaVersion>;
	heads: ReplicaId[];

	/**
	 * The edits in the order the replica integrated them. `applied` is the
	 * change each made to the replica's document at the time.
	 */
	log: Array<{
		id: ReplicaId;
		parents: ReplicaId[];
		edit?: Array<string | number>;
		revert?: ReplicaId[];
		applied: Array<string | number>;
	}>;
	waiting: ReplicaMessage[];
}

/** For each site, the highest clock from that site which an edit had seen. */
interface Seen {
	get(site: string): number | undefined;
	[Symbol.iterator](): Iterator<[string, number]>;
}

/**
 * What an edit had seen: what is in `base`, and the edits from its own site
 * up to its own clock. Consecutive edits from one site, which have seen
 * nothing new in between, share their base.
 */
class Successor implements Seen {
	readonly base: Map<string, number>;
	readonly site: string;
	readonly clock: number;

	constructor(base: Map<string, number>, site: string, clock: number) {
		this.base = base;
		this.site = site;
		this.clock = clock;
	}

	get(site: string): number | undefined {
		return site === this.site ? this.clock : this.base.get(site);
	}

	*[Symbol.iterator](): Iterator<[string, number]> {
		yield *this.base;
		yield [this.site, this.clock];
	}
}

/** A union string rebuilt from log position `k`, with the edits `keep` kept live. */
interface Rebuilt {
	k: number;
	keep: (entry: Entry) => boolean;
	segments: Segment[];
}

interface Entry {
	id: ReplicaId;
	parents: ReplicaId[];

	/** The edit, against its author's document; null for a revert. */
	edit: Edit | null;

	/** For a revert, the edits it reverts. */
	reverts: Entry[] | null;

	/** The reverts of this edit. It is active unless one of them is. */
	revertedBy: Entry[] | null;

	/** For each site, the highest clock from that site which this edit has seen. */
	seen: Seen;

	/**
	 * The change this edit made to this replica's document when it was
	 * integrated. Undoing these, latest first, rewinds the document.
	 */
	applied: Edit;

	/** Whether the union string still records which characters are this edit's. */
	live: boolean;
}

/**
 * A run of characters in the union string: the document, along with deleted
 * characters which an edit still to come might have been able to see.
 */
interface Segment {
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
}

/** What this replica knows about another site, from the edits it has sent. */
interface Peer {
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

function keyOf(id: ReplicaId): string {
	return id[0] + "@" + id[1];
}

export function compareIds(a: ReplicaId, b: ReplicaId): number {
	return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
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
	segments.splice(index + 1, 0, {
		text: segment.text.slice(offset),
		ins: segment.ins,
		dels: segment.dels,
		dead: false,
	});
	segment.text = segment.text.slice(0, offset);
}

/**
 * Lifts an edit from its author's document onto the union string, and
 * returns the change it makes to this replica's document, of length `length`,
 * if that is given.
 *
 * The author could see the characters of the edits it had seen, less those
 * which such an edit had deleted. An insertion goes immediately after the
 * character on its left in the author's document, then after any insertions
 * there from edits with a later id. Replaying the log in order does the same:
 * each later edit, none of which had seen this one, would put its insertion
 * immediately after that character, in front of this one. Staying next to
 * the left neighbour keeps a run of typing together when someone else types
 * at the same place.
 *
 * `all` says the edit had seen every edit in the log.
 */
function lift(
	segments: Segment[],
	entry: Entry,
	all: boolean,
	length?: number,
): Edit | undefined {
	const {id, seen} = entry;
	const want = length !== undefined;
	const insertSeq: S.Subseq = [];
	const deleteSeq: S.Subseq = [];
	let inserted = "";
	let deleted = "";
	// The characters of this replica's document which are behind the cursor.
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
	for (const op of entry.edit!.operations()) {
		if (op.type === "insert") {
			if (offset > 0) {
				split(segments, i++, offset);
				offset = 0;
			} else if (!all) {
				for (; i < segments.length; i++) {
					const segment = segments[i];
					if (
						segment.dead ||
						segment.ins === null ||
						compareIds(segment.ins.id, id) < 0
					) {
						break;
					}

					if (want && isVisible(segment)) {
						pass(segment.text.length, false);
					}
				}
			}

			segments.splice(i++, 0, {
				text: op.value,
				ins: entry,
				dels: null,
				dead: false,
			});
			if (want) {
				S.pushSegment(insertSeq, op.value.length, true);
				inserted += op.value;
			}

			continue;
		}

		const deleting = op.type === "delete";
		for (let n = op.end - op.start; n > 0;) {
			if (i >= segments.length) {
				throw new Error("Edit does not fit the document it was made for");
			}

			let segment = segments[i];
			const visible = all ? isVisible(segment) : isVisibleIn(segment, seen);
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

	if (!want) {
		return undefined;
	}

	S.pushSegment(insertSeq, length - passed, false);
	S.pushSegment(deleteSeq, length - passed, false);
	return synthesize(insertSeq, inserted, deleteSeq, deleted);
}

/**
 * Stops recording which characters belong to the given edits, which every
 * edit still to be lifted has seen. The characters they inserted become
 * plain text, and the characters they deleted are dropped.
 *
 * A dropped run leaves a marker if a live insertion follows it. An insertion
 * from an edit with an earlier id, placed in front of the run, stops there
 * instead of passing the insertions behind it. Nothing can be placed
 * between a marker and plain text which follows it, so that marker goes too.
 */
function fold(segments: Segment[], entries: Set<Entry>): Segment[] {
	const result: Segment[] = [];
	let last: Segment | undefined;
	for (const segment of segments) {
		// What is folded stays as it is now: an edit which has been reverted
		// keeps its characters hidden, and its deletions undone.
		if (segment.ins !== null && entries.has(segment.ins)) {
			if (isActive(segment.ins)) {
				segment.ins = null;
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
				result.push((last = segment));
			}

			continue;
		}

		if (segment.ins === null) {
			if (last !== undefined && last.dead) {
				result.pop();
				last = result[result.length - 1];
			}

			if (
				segment.dels === null &&
				last !== undefined &&
				last.ins === null &&
				last.dels === null &&
				!last.dead
			) {
				last.text += segment.text;
				continue;
			}
		}

		result.push((last = segment));
	}

	if (last !== undefined && last.dead) {
		result.pop();
	}

	return result;
}

/**
 * The change which `added` makes to this replica's document: from the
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

	return synthesize(insertSeq, inserted, deleteSeq, deleted);
}

/**
 * A copy of a document which can be edited independently and kept in sync
 * with other copies by exchanging messages.
 *
 * A replica holds a plain string and a log of edits. Each local edit produces
 * one message, which is sent to the other replicas once. Messages can arrive
 * in any order and more than once. Replicas which have received the same
 * messages hold the same string.
 *
 * It does not matter how the messages travel. A server which relays messages
 * between clients is itself a replica, and so is each peer in a network with
 * no server.
 *
 * The document is what you get by replaying the log in the order of its ids
 * over a union string, which keeps deleted characters so that concurrent
 * insertions can be ordered against them. Each edit is lifted onto the union
 * string according to what its author had seen.
 *
 * The replica keeps the union string for the end of the log, but only as
 * much of it as an edit still to come could need: the recent edits which
 * some other site has not yet been seen to have seen stay live, with their
 * characters marked, and the rest are folded into plain text. A new edit is
 * lifted straight onto it wherever its id falls among the live edits.
 *
 * Folding is a guess about the edits still to come: a site which has fallen
 * far behind, or which has never been heard from, does not hold it back.
 * When an edit arrives which had not seen a folded edit, the replica rewinds
 * the document to the latest point in its log which every later edit has
 * seen, and replays the edits after it. `revert()` of a folded edit does the
 * same on the side.
 */
export class Replica {
	readonly site: string;
	declare [_value]: string | null;

	/** The length of the document. */
	declare [_length]: number;
	declare [_clock]: number;

	/** The edits in the order of their ids. */
	declare [_log]: Entry[];

	/** The edits in the order they were integrated. */
	declare [_order]: Entry[];

	/** The edits in the log from each site, in the order of their ids. */
	declare [_sites]: Map<string, Entry[]>;
	declare [_heads]: Map<string, ReplicaId>;
	declare [_waiting]: ReplicaMessage[];
	declare [_version]: Map<string, number>;

	/** For each site, what the latest edit integrated from it had seen. */
	declare [_latest]: Map<string, Seen>;

	/** For each site, the highest clock of its edits which trim() discarded. */
	declare [_trimmed]: Map<string, number>;

	/** The union string for the end of the log. */
	declare [_segments]: Segment[];

	/** The edits whose characters are marked in the union string. */
	declare [_live]: Entry[];

	/** For each site, the highest clock of its edits in the log which are not live. */
	declare [_folded]: Map<string, number>;
	declare [_peers]: Map<string, Peer>;

	/**
	 * @param site - A name for this replica which no other replica of the
	 * document uses.
	 * @param value - The starting document. Every replica must start from the
	 * same value.
	 */
	constructor(site: string, value = "") {
		this[_clock] = 0;
		this[_log] = [];
		this[_order] = [];
		this[_sites] = new Map<string, Entry[]>();
		this[_heads] = new Map<string, ReplicaId>();
		this[_waiting] = [];
		this[_version] = new Map<string, number>();
		this[_latest] = new Map<string, Seen>();
		this[_trimmed] = new Map<string, number>();
		this[_live] = [];
		this[_folded] = new Map<string, number>();
		this[_peers] = new Map<string, Peer>();
		this.site = site;
		this[_value] = value;
		this[_length] = value.length;
		this[_segments] = value
			? [{text: value, ins: null, dels: null, dead: false}]
			: [];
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

	/** The number of edits in this replica's log. */
	get size(): number {
		return this[_log].length;
	}

	/**
	 * For each site, the highest clock of the edits from that site which this
	 * replica has integrated. Pass it to the other replicas' `trim()`.
	 */
	get version(): ReplicaVersion {
		return Object.fromEntries(this[_version]);
	}

	/**
	 * The edits which trim() has discarded, as a version. A replica can take
	 * a message from another only if that one had integrated all of these;
	 * otherwise, start a replica again from the full history.
	 */
	get trimmed(): ReplicaVersion {
		return Object.fromEntries(this[_trimmed]);
	}

	/**
	 * Starts a replica from another's snapshot. The new replica needs a site
	 * which no other replica of the document uses, and the others must count
	 * it in their calls to `trim()` from then on.
	 */
	static from(site: string, snapshot: ReplicaSnapshot): Replica {
		const replica = new Replica(site, snapshot.value);
		replica[_clock] = snapshot.clock;
		for (const site in snapshot.trimmed) {
			replica[_trimmed].set(site, snapshot.trimmed[site]);
			replica[_version].set(site, snapshot.trimmed[site]);
		}

		for (const {id, parents, edit, applied} of snapshot.log) {
			replica[_order].push({
				id,
				parents,
				edit: edit ? new Edit(edit) : null,
				reverts: null,
				revertedBy: null,
				seen: undefined!,
				applied: new Edit(applied),
				live: false,
			});
		}

		// The union string starts as the document alone, with every edit
		// folded. An edit which arrives not having seen one of them rebuilds it.
		replica[_log] = replica[_order]
			.slice().sort((a, b) => compareIds(a.id, b.id));

		// An edit comes after its parents in the order they were integrated.
		for (let i = 0; i < replica[_order].length; i++) {
			const entry = replica[_order][i];
			entry.seen = replica[_seenOf](entry.id, entry.parents);
			const targets = snapshot.log[i].revert;
			if (targets) {
				replica[_link](entry, targets);
			}
		}

		for (const entry of replica[_log]) {
			const [clock, site] = entry.id;
			let entries = replica[_sites].get(site);
			if (!entries) {
				replica[_sites].set(site, (entries = []));
			}

			entries.push(entry);
			replica[_version].set(site, clock);
			replica[_folded].set(site, clock);
		}

		for (const id of snapshot.heads) {
			replica[_heads].set(keyOf(id), id);
		}

		for (const other in snapshot.latest) {
			const seen = new Map(Object.entries(snapshot.latest[other]));
			replica[_latest].set(other, seen);
			if (other !== site) {
				replica[_peers].set(other, {
					seen,
					unseen: replica[_countUnseen](seen),
					limit: MIN_LIMIT,
				});
			}
		}

		replica[_waiting] = snapshot.waiting.slice();
		return replica;
	}

	/** Whether this replica has integrated the edit with the given id. */
	has(id: ReplicaId): boolean {
		return (!!this[_entry](id) || id[0] <= (this[_trimmed].get(id[1]) ?? 0));
	}

	/**
	 * Discards the start of the log, which no message still to come can be
	 * concurrent with, to save memory. Discarded edits can no longer be
	 * reverted. Messages are still accepted in any order afterwards.
	 *
	 * `versions` maps the site of each other replica to a `version` it
	 * reported, which may be out of date. Every replica of the document must
	 * be accounted for, including any which started from a snapshot, either
	 * there or by having sent this replica an edit. A replica with neither
	 * keeps everything from being discarded.
	 *
	 * An edit can go once each other replica is known to have integrated it:
	 * the latest edit received from it had seen it, or it reported a version
	 * which includes it, and this replica has integrated every edit that
	 * replica had made by then. Any message still to come from it was made
	 * after it saw the edit.
	 *
	 * Nothing at or after `keep` is discarded, so that it can still be
	 * reverted.
	 *
	 * Returns the number of edits discarded.
	 */
	trim(
		versions: Record<string, ReplicaVersion> = {},
		keep?: ReplicaId,
	): number {
		// For each other site, what it is known to have integrated.
		const known = new Map<string, Map<string, number>>();
		for (const [site, seen] of this[_latest]) {
			if (site !== this.site) {
				known.set(site, new Map(seen));
			}
		}

		for (const site in versions) {
			if (site === this.site) {
				continue;
			}

			const report = versions[site];
			let covered = known.get(site);
			if (!covered) {
				covered = new Map();
				known.set(site, covered);
			}

			// The report counts once this replica has every edit which the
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

			// Trimming fixes whether an edit is in effect, so every replica must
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

			// The log holds a site's edits in order, so this is its first.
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
	 * Stops waiting for a replica which has left for good, so that trim() can
	 * discard what it had not seen. The site must send nothing more which it
	 * made before this replica forgot it, and make no new edits.
	 */
	forget(site: string): void {
		this[_latest].delete(site);
		this[_peers].delete(site);
	}

	/**
	 * The state of this replica, from which another can start with
	 * `Replica.from()`. It holds the log, so call `trim()` first to keep it
	 * small.
	 */
	snapshot(): ReplicaSnapshot {
		return {
			value: this.value,
			clock: this[_clock],
			trimmed: Object.fromEntries(this[_trimmed]),
			latest: Object.fromEntries(
				Array.from(this[_latest], ([site, seen]) => [
					site,
					Object.fromEntries(seen),
				]),
			),
			heads: Array.from(this[_heads].values()),
			log: this[_order].map((entry) => ({
				id: entry.id,
				parents: entry.parents,
				...(entry.edit
					? {edit: entry.edit.parts.slice()}
					: {revert: entry.reverts!.map((target) => target.id)}),
				applied: entry.applied.parts.slice(),
			})),
			waiting: this[_waiting].slice(),
		};
	}

	/**
	 * Applies an edit made on this replica, and returns the message to send
	 * to the other replicas.
	 */
	edit(edit: Edit): ReplicaMessage {
		const length = edit.parts[edit.parts.length - 1];
		if (length !== this[_length]) {
			throw new Error(
				`Edit is for a document of length ${length}, but the document has length ${this[_length]}`,
			);
		}

		const message: ReplicaMessage = {
			id: [this[_clock] + 1, this.site],
			parents: Array.from(this[_heads].values()),
			edit: edit.parts.slice(),
		};
		this[_integrate](message);
		return message;
	}

	/**
	 * Takes a message from another replica.
	 *
	 * Returns the edit which takes the previous value to the new value, or
	 * null if the value did not change: the message was a duplicate, or it is
	 * waiting for an edit it depends on.
	 */
	receive(message: ReplicaMessage): Edit | null {
		if (this.has(message.id)) {
			return null;
		}

		this[_waiting].push(message);
		let change: Edit | null = null;
		for (let progress = true; progress;) {
			progress = false;
			for (let i = 0; i < this[_waiting].length; i++) {
				const next = this[_waiting][i];
				if (this.has(next.id)) {
					this[_waiting].splice(i--, 1);
				} else if (next.parents.every((parent) => this.has(parent))) {
					this[_waiting].splice(i--, 1);
					const step = this[_integrate](next);
					change = change ? change.compose(step) : step;
					progress = true;
				}
			}
		}

		return change;
	}

	/**
	 * Reverts the given edits: takes back their effect where their characters
	 * are now, leaving every other edit in place. What they inserted is
	 * hidden, and what they deleted comes back where it was, unless another
	 * edit deleted it too. Any edit can be reverted, this replica's own or
	 * another's.
	 *
	 * Returns the message to send, and the change to this replica's document,
	 * or null if there was nothing left to take back. To redo, revert the
	 * revert.
	 *
	 * `change`, if given, is what the revert changes in the document, known
	 * some other way, such as from an undo history with nothing else since.
	 * It saves rebuilding the union string to work it out. It must be right.
	 */
	revert(
		ids: ReplicaId[],
		change?: Edit,
	): {message: ReplicaMessage; edit: Edit} | null {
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

		const message: ReplicaMessage = {
			id: [this[_clock] + 1, this.site],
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
	reverting(ids: ReplicaId[]): Edit | null {
		const preview = this[_preview](ids);
		return preview && preview.change;
	}

	/**
	 * The change which reverting the given edits would make, and the union
	 * string rebuilt to work it out, if it had to be, which serves for the
	 * revert itself.
	 */
	[_preview](ids: ReplicaId[]): {change: Edit; rebuilt?: Rebuilt} | null {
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
			id: [this[_clock] + 1, this.site],
			parents: [],
			edit: null,
			reverts: null,
			revertedBy: null,
			seen: new Map<string, number>(),
			applied: undefined!,
			live: true,
		};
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
	[_link](entry: Entry, ids: ReplicaId[]): void {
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
	[_seenOf](id: ReplicaId, parents: ReplicaId[]): Seen {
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

	[_integrate](message: ReplicaMessage, known?: Edit, rebuilt?: Rebuilt): Edit {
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

		// An edit whose parents are exactly this replica's heads has seen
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

		if (id[1] !== this.site) {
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
		// in effect, once no replica could still be missing a revert of it.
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

	/** The position in the log of the edit with the given id, or where it would go. */
	/** The entry in the log with the given id, if there is one. */
	[_entry](id: ReplicaId): Entry | undefined {
		const entry = this[_log][this[_indexOf](id)];
		return entry && entry.id[0] === id[0] && entry.id[1] === id[1]
			? entry
			: undefined;
	}

	[_indexOf](id: ReplicaId): number {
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
