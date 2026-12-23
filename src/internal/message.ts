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
 * For each site, the highest clock of the edits from that site which a
 * copy has integrated. A copy integrates each site's edits in order, so
 * this says exactly which edits it has. Safe to pass through JSON.
 */
export type StateVersion = Record<string, number>;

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
