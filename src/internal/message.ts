import {Edit} from "../edit.js";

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
export class TrimmedError extends Error {
	constructor([
		clock,
		site,
	]: EditId, problem = "needs edits which this copy has trimmed") {
		super(`Edit ${clock}@${site} ${problem}`);
		this.name = "TrimmedError";
	}
}

/** The clock which a version has for a site, or 0. Any string can be a site. */
export function clockIn(version: StateVersion, site: string): number {
	return Object.hasOwn(version, site) ? version[site] : 0;
}

export function compareIds(a: EditId, b: EditId): number {
	return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
}

/**
 * Throws unless the message's clock is one more than the highest clock of
 * its parents, or 1 if it has none, as every copy makes them. Without this,
 * a copy could send a clock near the largest safe integer, and every copy
 * which took it would run out of clocks.
 */
export function checkClock({id: [clock], parents}: StateMessage): void {
	let highest = 0;
	for (const [parent] of parents) {
		highest = Math.max(highest, parent);
	}

	if (clock !== highest + 1 || !Number.isSafeInteger(clock)) {
		throw new Error(
			`Message has clock ${clock}, but its parents make it ${highest + 1}`,
		);
	}
}

function isId(id: unknown): id is EditId {
	return Array.isArray(id) &&
		id.length === 2 &&
		Number.isSafeInteger(id[0]) &&
		id[0] > 0 &&
		typeof id[1] === "string";
}

/**
 * Throws unless a message has the shape of one which a copy could have made.
 * Whether it fits the document depends on the edits before it.
 */
export function checkMessage(message: StateMessage): void {
	const {id, parents, edit, revert} = message;
	if (
		!isId(id) ||
		!Array.isArray(parents) ||
		!parents.every(isId) ||
		!edit === !revert ||
		// An edit can only revert those before it.
		(revert &&
			!(Array.isArray(revert) &&
				revert.every((target) => isId(target) && target[0] < id[0])))
	) {
		throw new TypeError(`Bad message: ${JSON.stringify(message)}`);
	}

	checkClock(message);
	if (edit) {
		// Throws for parts which are not an edit's.
		const {parts} = new Edit(edit);
		if (!parts.every((part) =>
			typeof part === "string" || Number.isSafeInteger(part))) {
			throw new TypeError(`Bad message: ${JSON.stringify(message)}`);
		}
	}
}

/** Throws unless a presence is one which a copy could have made. */
export function checkPresence(presence: StatePresence): void {
	const {id, seq, parents, selection, author} = presence;
	const isIndex = (n: unknown): boolean =>
		Number.isSafeInteger(n) && (n as number) >= 0;
	if (
		typeof id !== "string" ||
		!isIndex(seq) ||
		!Array.isArray(parents) ||
		(author !== undefined && typeof author !== "string") ||
		(selection !== null &&
			!(selection &&
				isIndex(selection.start) &&
				isIndex(selection.end) &&
				selection.start <= selection.end &&
				["forward", "backward", "none"].includes(selection.direction)))
	) {
		throw new TypeError(`Bad presence: ${JSON.stringify(presence)}`);
	}
}
