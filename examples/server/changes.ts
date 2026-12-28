/**
 * Groups the edits between two versions into changes which a person can read
 * and reject: what one person did in one place without a long pause. Nobody
 * wants to review keystrokes.
 */
import type {
	EditId,
	ReviewSpan,
	StateMessage,
	StateVersion,
} from "@b9g/revise/state.js";

import {clockIn} from "./protocol.ts";

/** How long a pause ends a change, in milliseconds. */
const PAUSE = 60_000;

/** How much of the text between two edits can be left alone in one change. */
const GAP = 2;

export interface Change {
	/** The copies which made it: usually one. */
	authors: string[];

	/** The edits to revert to reject it. */
	ids: EditId[];

	/** When it began and ended, if its edits say. */
	start: number | undefined;
	end: number | undefined;

	/** How it came about, such as "type" or "paste", if it was all one way. */
	source: string | undefined;
	inserted: string;
	deleted: string;
}

/** Text to show, with the change it is part of. */
export interface Run {
	text: string;
	kind: "insert" | "delete" | null;

	/** The copy which typed it, or null if the document began with it. */
	author: string | null;
	change: Change | null;
}

export function keyOf([clock, site]: EditId): string {
	return `${clock}@${site}`;
}

/** The version with the first `count` of the messages. */
export function versionAt(
	messages: StateMessage[],
	count: number,
): StateVersion {
	const version: StateVersion = {};
	for (const {id: [clock, site]} of messages.slice(0, count)) {
		version[site] = Math.max(clockIn(version, site), clock);
	}

	return version;
}

/**
 * The runs of text to show for the spans of a comparison made with `gone`, and
 * the changes they are part of, in the order they come in the text.
 */
export function groupSpans(
	spans: ReviewSpan[],
	messages: Map<string, StateMessage>,
): {runs: Run[]; changes: Change[]} {
	// Edits in the same group lead to the same root.
	const parents = new Map<string, string>();
	const rootOf = (key: string): string => {
		let root = key;
		for (let next; (next = parents.get(root)) !== undefined;) {
			root = next;
		}

		if (root !== key) {
			parents.set(key, root);
		}

		return root;
	};
	const join = (a: EditId, b: EditId): void => {
		const [first, second] = [rootOf(keyOf(a)), rootOf(keyOf(b))];
		if (first !== second) {
			parents.set(second, first);
		}
	};

	/** Whether two edits which touch can be one change. */
	const isTogether = (a: EditId, b: EditId): boolean => {
		const first = messages.get(keyOf(a))?.time;
		const second = messages.get(keyOf(b))?.time;
		return a[1] === b[1] &&
			(first === undefined ||
				second === undefined ||
				Math.abs(first - second) <= PAUSE);
	};

	let last: EditId[] = [];
	let between = 0;
	for (const {text, change, by} of spans) {
		if (!change) {
			between += text.length;
			// A change stays within its paragraph.
			if (between > GAP || text.includes("\n")) {
				last = [];
			}

			continue;
		}

		between = 0;
		for (const id of by) {
			for (const other of [...last, ...by]) {
				// It takes all of them to take back what shows.
				if (
					other !== id &&
					((change !== "gone" && by.includes(other)) || isTogether(other, id))
				) {
					join(other, id);
				}
			}
		}

		last = by;
	}

	const groups = new Map<string, {change: Change; seen: Set<string>}>();
	const groupOf = (id: EditId): {change: Change; seen: Set<string>} => {
		const root = rootOf(keyOf(id));
		let group = groups.get(root);
		if (!group) {
			group = {
				change: {
					authors: [],
					ids: [],
					start: undefined,
					end: undefined,
					source: undefined,
					inserted: "",
					deleted: "",
				},
				seen: new Set(),
			};
			groups.set(root, group);
		}

		return group;
	};
	const changes = new Set<Change>();
	const runs: Run[] = [];
	for (const {text, change: kind, id, by} of spans) {
		for (const cause of by) {
			const {change, seen} = groupOf(cause);
			const key = keyOf(cause);
			if (seen.has(key)) {
				continue;
			}

			const {time, source} = messages.get(key) ?? {};
			change.source = !seen.size || change.source === source
				? source
				: undefined;
			seen.add(key);
			change.ids.push(cause);
			if (!change.authors.includes(cause[1])) {
				change.authors.push(cause[1]);
			}

			if (time !== undefined) {
				change.start = Math.min(change.start ?? time, time);
				change.end = Math.max(change.end ?? time, time);
			}
		}

		if (kind === "gone") {
			continue;
		}

		const change = kind && groupOf(by[0]).change;
		if (change) {
			changes.add(change);
			change[kind === "insert" ? "inserted" : "deleted"] += text;
		}

		const author = id && id[1];
		const last = runs[runs.length - 1];
		if (
			last &&
			last.kind === kind &&
			last.author === author &&
			last.change === change
		) {
			last.text += text;
		} else {
			runs.push({text, kind, author, change});
		}
	}

	return {runs, changes: [...changes]};
}
