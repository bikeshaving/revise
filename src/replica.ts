import {consolidate, Edit, factor, Subseq as S, synthesize} from "./edit.js";

const _value = Symbol.for("Replica._value");
const _clock = Symbol.for("Replica._clock");
const _log = Symbol.for("Replica._log");
const _known = Symbol.for("Replica._known");
const _heads = Symbol.for("Replica._heads");
const _waiting = Symbol.for("Replica._waiting");
const _version = Symbol.for("Replica._version");
const _latest = Symbol.for("Replica._latest");
const _trimmed = Symbol.for("Replica._trimmed");
const _seenOf = Symbol.for("Replica._seenOf");
const _integrate = Symbol.for("Replica._integrate");
const _isCheckpoint = Symbol.for("Replica._isCheckpoint");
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
	edit: Array<string | number>;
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
	log: Array<{
		id: ReplicaId;
		parents: ReplicaId[];
		edit: Array<string | number>;
		applied: Array<string | number>;
	}>;
	waiting: ReplicaMessage[];
}

interface Entry {
	id: ReplicaId;
	key: string;
	parents: ReplicaId[];
	edit: Edit;

	/** For each site, the highest clock from that site which this edit has seen. */
	seen: Map<string, number>;

	/** The edit as it was last applied to this replica's document. */
	applied: Edit;
}

interface Replayed {
	entry: Entry;

	/** The characters this edit inserted, in the union string. */
	ins: S.Subseq;

	/** The characters this edit deleted, in the union string. */
	del: S.Subseq;
}

interface Rebuilt {
	union: string;

	/** The characters of the union string which are not in the document. */
	hidden: S.Subseq;
	replayed: Replayed[];
}

function keyOf(id: ReplicaId): string {
	return id[0] + "@" + id[1];
}

function compareIds(a: ReplicaId, b: ReplicaId): number {
	return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
}

/** A subseq of the given length which includes nothing. */
function none(length: number): S.Subseq {
	return length ? [length] : [];
}

/** The parts of `text` which `subseq` includes, or the parts it excludes. */
function pick(text: string, subseq: S.Subseq, included: boolean): string {
	let result = "";
	let i = 0;
	for (const [length, isIncluded] of S.segments(subseq)) {
		if (isIncluded === included) {
			result += text.slice(i, i + length);
		}

		i += length;
	}

	return result;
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
 * An edit which has seen everything this replica knows is applied as written.
 * Otherwise the replica rewinds to the latest point in its log which every
 * later edit has seen, and replays the edits after it. The replay runs over a
 * union string, which keeps deleted characters so that concurrent insertions
 * can be ordered against them. The union string is rebuilt from the deleted
 * text which edits carry, and is discarded when the replay is done.
 */
export class Replica {
	readonly site: string;
	declare [_value]: string;
	declare [_clock]: number;
	declare [_log]: Entry[];
	declare [_known]: Map<string, Entry>;
	declare [_heads]: Map<string, ReplicaId>;
	declare [_waiting]: ReplicaMessage[];
	declare [_version]: Map<string, number>;

	/** For each site, what the latest edit integrated from it had seen. */
	declare [_latest]: Map<string, Map<string, number>>;

	/** For each site, the highest clock of its edits which trim() discarded. */
	declare [_trimmed]: Map<string, number>;

	/**
	 * @param site - A name for this replica which no other replica of the
	 * document uses.
	 * @param value - The starting document. Every replica must start from the
	 * same value.
	 */
	constructor(site: string, value = "") {
		this[_clock] = 0;
		this[_log] = [];
		this[_known] = new Map<string, Entry>();
		this[_heads] = new Map<string, ReplicaId>();
		this[_waiting] = [];
		this[_version] = new Map<string, number>();
		this[_latest] = new Map<string, Map<string, number>>();
		this[_trimmed] = new Map<string, number>();
		this.site = site;
		this[_value] = value;
	}

	get value(): string {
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

	/** Whether this replica has integrated the edit with the given id. */
	has(id: ReplicaId): boolean {
		return (
			this[_known].has(keyOf(id)) || id[0] <= (this[_trimmed].get(id[1]) ?? 0)
		);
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
	 * Returns the number of edits discarded.
	 */
	trim(versions: Record<string, ReplicaVersion> = {}): number {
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
			const [clock, site] = this[_log][k].id;
			let everywhere = true;
			for (const covered of known.values()) {
				if ((covered.get(site) ?? 0) < clock) {
					everywhere = false;
					break;
				}
			}

			if (!everywhere) {
				break;
			}

			k++;
		}

		k = this[_checkpointBefore](k);
		for (const entry of this[_log].splice(0, k)) {
			this[_known].delete(entry.key);
			const [clock, site] = entry.id;
			if ((this[_trimmed].get(site) ?? 0) < clock) {
				this[_trimmed].set(site, clock);
			}
		}

		return k;
	}

	/**
	 * The state of this replica, from which another can start with
	 * `Replica.from()`. It holds the log, so call `trim()` first to keep it
	 * small.
	 */
	snapshot(): ReplicaSnapshot {
		return {
			value: this[_value],
			clock: this[_clock],
			trimmed: Object.fromEntries(this[_trimmed]),
			latest: Object.fromEntries(
				Array.from(this[_latest], ([site, seen]) => [
					site,
					Object.fromEntries(seen),
				]),
			),
			heads: Array.from(this[_heads].values()),
			log: this[_log].map((entry) => ({
				id: entry.id,
				parents: entry.parents,
				edit: entry.edit.parts.slice(),
				applied: entry.applied.parts.slice(),
			})),
			waiting: this[_waiting].slice(),
		};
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
			const entry: Entry = {
				id,
				key: keyOf(id),
				parents,
				edit: new Edit(edit),
				seen: replica[_seenOf](id, parents),
				applied: new Edit(applied),
			};
			replica[_log].push(entry);
			replica[_known].set(entry.key, entry);
			replica[_version].set(id[1], id[0]);
		}

		for (const id of snapshot.heads) {
			replica[_heads].set(keyOf(id), id);
		}

		for (const site in snapshot.latest) {
			replica[_latest].set(
				site,
				new Map(Object.entries(snapshot.latest[site])),
			);
		}

		replica[_waiting] = snapshot.waiting.slice();
		return replica;
	}

	/**
	 * Applies an edit made on this replica, and returns the message to send
	 * to the other replicas.
	 */
	edit(edit: Edit): ReplicaMessage {
		const length = edit.parts[edit.parts.length - 1];
		if (length !== this[_value].length) {
			throw new Error(
				`Edit is for a document of length ${length}, but the document has length ${this[_value].length}`,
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
	 * Computes an edit which undoes the given edits in the current document,
	 * leaving every other edit in place. It does not change the document:
	 * pass the result to `edit()` to apply it and send it.
	 *
	 * Characters which the given edits inserted, and which are still there,
	 * are deleted. Characters which they deleted are inserted again where
	 * they were, unless another edit deleted them too, or the given edits had
	 * inserted them in the first place.
	 *
	 * Returns null if there is nothing left to undo. To redo, revert the edit
	 * which did the undoing.
	 */
	revert(ids: ReplicaId[]): Edit | null {
		const keys = new Set(ids.map(keyOf));
		let first = this[_log].length;
		for (let i = 0; i < this[_log].length; i++) {
			if (keys.has(this[_log][i].key)) {
				first = i;
				break;
			}
		}

		if (first === this[_log].length) {
			return null;
		}

		const {union, hidden, replayed} = this[_rebuild](
			this[_checkpointBefore](first),
		);
		let ins = none(union.length);
		let del = none(union.length);
		let deletedByOthers = none(union.length);
		for (const {entry, ins: entryIns, del: entryDel} of replayed) {
			if (keys.has(entry.key)) {
				ins = S.union(ins, entryIns);
				del = S.union(del, entryDel);
			} else {
				deletedByOthers = S.union(deletedByOthers, entryDel);
			}
		}

		const removing = S.difference(ins, hidden);
		const restoring = S.difference(S.difference(del, ins), deletedByOthers);
		if (
			!S.measure(removing).includedLength &&
			!S.measure(restoring).includedLength
		) {
			return null;
		}

		// Against the current document, with the restored characters treated
		// as insertions.
		const stillHidden = S.difference(hidden, restoring);
		return synthesize(
			S.shrink(restoring, stillHidden),
			pick(union, restoring, true),
			S.shrink(removing, hidden),
			pick(union, removing, true),
		);
	}

	/**
	 * What an edit with the given parents has seen: everything they had seen,
	 * and everything trim() discarded, which every edit still to come has
	 * seen.
	 */
	[_seenOf](id: ReplicaId, parents: ReplicaId[]): Map<string, number> {
		const seen = new Map(this[_trimmed]);
		for (const parent of parents) {
			const entry = this[_known].get(keyOf(parent));
			if (!entry) {
				continue;
			}

			for (const [site, clock] of entry.seen) {
				if ((seen.get(site) ?? 0) < clock) {
					seen.set(site, clock);
				}
			}
		}

		seen.set(id[1], id[0]);
		return seen;
	}

	[_integrate](message: ReplicaMessage): Edit {
		const {id, parents} = message;
		const entry: Entry = {
			id,
			key: keyOf(id),
			parents,
			edit: new Edit(message.edit),
			seen: this[_seenOf](id, parents),
			applied: undefined!,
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
		this[_known].set(entry.key, entry);
		for (const parent of parents) {
			this[_heads].delete(keyOf(parent));
		}

		this[_heads].set(entry.key, id);
		this[_version].set(id[1], id[0]);
		this[_latest].set(id[1], entry.seen);
		this[_clock] = Math.max(this[_clock], id[0]);
		if (direct) {
			entry.applied = entry.edit;
			this[_value] = entry.edit.apply(this[_value]);
			return entry.edit;
		}

		return this[_replay](position, entry);
	}

	/** Whether every entry at or after `k` has seen every entry before `k`. */
	[_isCheckpoint](k: number): boolean {
		const before = new Map<string, number>();
		for (let a = 0; a < k; a++) {
			// The log is in clock order, so the last entry for a site wins.
			const [clock, site] = this[_log][a].id;
			before.set(site, clock);
		}

		for (let b = k; b < this[_log].length; b++) {
			const seen = this[_log][b].seen;
			for (const [site, clock] of before) {
				if ((seen.get(site) ?? 0) < clock) {
					return false;
				}
			}
		}

		return true;
	}

	/** The latest log position at or before `position` which is a checkpoint. */
	[_checkpointBefore](position: number): number {
		let k = position;
		while (!this[_isCheckpoint](k)) {
			k--;
		}

		return k;
	}

	/**
	 * Rebuilds the union string for the log from position `k`, which must be
	 * a checkpoint, and records how each edit after it was last applied.
	 * `added`, if given, is an entry which is in the log but not yet in the
	 * document.
	 */
	[_rebuild](k: number, added?: Entry): Rebuilt {
		const window = this[_log].slice(k);

		// Rewind the document to the checkpoint.
		let union = this[_value];
		for (let i = window.length - 1; i >= 0; i--) {
			if (window[i] !== added) {
				union = window[i].applied.invert().apply(union);
			}
		}

		// Replay the window over a union string. Nothing is hidden at the
		// checkpoint, because every edit in the window has seen everything
		// before it.
		let hidden = none(union.length);
		const replayed: Replayed[] = [];
		for (const entry of window) {
			// Split the union string by what this edit's author could see:
			// characters from edits it had not seen, and characters which
			// edits it had seen deleted.
			let unseen = none(union.length);
			let deletedBefore = none(union.length);
			for (const other of replayed) {
				const [clock, site] = other.entry.id;
				if ((entry.seen.get(site) ?? 0) >= clock) {
					deletedBefore = S.union(deletedBefore, other.del);
				} else {
					unseen = S.union(unseen, other.ins);
				}
			}

			// Lift the edit from the author's document onto the union string.
			// Its insertions go immediately after the character on their left
			// in the author's document: before deleted characters at that
			// position, and before insertions from earlier edits which the
			// author had not seen. Staying next to the left neighbour keeps a
			// run of typing together when someone else types at the same place.
			const [insAuthor, inserted, delAuthor] = factor(entry.edit);
			const invisible = S.shrink(deletedBefore, unseen);
			const [insSeen] = S.interleave(insAuthor, invisible);
			const delSeen = S.expand(delAuthor, invisible);
			const [ins] = S.interleave(insSeen, unseen);
			const del = S.expand(delSeen, unseen);

			// The same edit against this replica's document, kept for the
			// next rewind.
			const deleting = S.difference(del, hidden);
			entry.applied = synthesize(
				S.shrink(ins, S.expand(hidden, ins)),
				inserted,
				S.shrink(deleting, hidden),
				pick(union, deleting, true),
			);

			// Advance the union string.
			union = consolidate(S.complement(ins), union, ins, inserted);
			hidden = S.union(S.expand(hidden, ins), S.expand(del, ins));
			for (const other of replayed) {
				other.ins = S.expand(other.ins, ins);
				other.del = S.expand(other.del, ins);
			}

			replayed.push({entry, ins, del: S.expand(del, ins)});
		}

		return {union, hidden, replayed};
	}

	[_replay](position: number, added: Entry): Edit {
		const {union, hidden, replayed} = this[_rebuild](
			this[_checkpointBefore](position),
			added,
		);
		this[_value] = pick(union, hidden, false);

		// The change to this replica's document is what the added edit
		// contributes to the union string: its insertions, and the characters
		// only it deleted. The other edits in the window were already here.
		let hiddenByOthers = none(union.length);
		let own = replayed[0];
		for (const other of replayed) {
			if (other.entry === added) {
				own = other;
			} else {
				hiddenByOthers = S.union(hiddenByOthers, other.del);
			}
		}

		const deleting = S.difference(own.del, hiddenByOthers);
		return synthesize(
			S.shrink(own.ins, hiddenByOthers),
			factor(added.edit)[1],
			S.shrink(S.shrink(deleting, own.ins), S.shrink(hiddenByOthers, own.ins)),
			pick(union, deleting, true),
		);
	}
}
