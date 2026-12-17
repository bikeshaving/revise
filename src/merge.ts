import {Subseq as S, synthesize} from "./edit.js";
import type {Edit} from "./edit.js";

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
}

/**
 * For each site, the highest clock of the edits from that site which a
 * copy has integrated. A copy integrates each site's edits in order, so
 * this says exactly which edits it has. Safe to pass through JSON.
 */
export type StateVersion = Record<string, number>;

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
 * What an edit had seen: what is in `base`, and the edits from its own site
 * up to its own clock. Consecutive edits from one site, which have seen
 * nothing new in between, share their base.
 */
export class Successor implements Seen {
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
export interface Rebuilt {
	k: number;
	keep: (entry: Entry) => boolean;
	segments: Segment[];
}

export interface Entry {
	id: EditId;
	parents: EditId[];

	/** The edit, against its author's document; null for a revert. */
	edit: Edit | null;

	/** For a revert, the edits it reverts. */
	reverts: Entry[] | null;

	/** The reverts of this edit. It is active unless one of them is. */
	revertedBy: Entry[] | null;

	/** For each site, the highest clock from that site which this edit has seen. */
	seen: Seen;

	/**
	 * The change this edit made to this copy's document when it was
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
}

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
export const MIN_LIMIT = 64;

export function keyOf(id: EditId): string {
	return id[0] + "@" + id[1];
}

export function compareIds(a: EditId, b: EditId): number {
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
export function isVisible(segment: Segment, absent?: Entry): boolean {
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
export function closure(targets: Entry[]): Set<Entry> {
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
export function indexAfter(entries: Entry[], clock: number): number {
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
export function unapply(edit: Edit, text: string): string {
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
 * returns the change it makes to this copy's document, of length `length`,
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
export function lift(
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
export function fold(segments: Segment[], entries: Set<Entry>): Segment[] {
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
 * The change which `added` makes to this copy's document: from the
 * document as if it had not happened to the document with it.
 */
export function changeOf(segments: Segment[], added: Entry): Edit {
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
