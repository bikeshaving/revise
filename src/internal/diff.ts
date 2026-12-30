/**
 * Finds what two texts have in common, for the smallest edit between them:
 * by lines, and then by words in the lines which differ. Matching single
 * characters would give a smaller edit still, but between two different words
 * it keeps letters which have nothing to do with each other.
 */

/** A run which both sides have: where it starts in each, and its length. */
export type Match = [start1: number, start2: number, length: number];

// Finding the shortest edit takes time and memory in proportion to the square
// of its size. Past this many tokens, the diff is done in parts.
const MAX_DISTANCE = 400;

// A word is a run of letters, digits and marks. In scripts which are written
// without spaces, each character is a word of its own.
const UNSPACED =
	"[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}]";
const WORDS = new RegExp(
	`${UNSPACED}\\p{M}*|(?:(?!${UNSPACED})[\\p{L}\\p{N}\\p{M}_])+|[^\\S\\n]+|[^]`,
	"gu",
);
const LINES = /[^\n]*\n|[^\n]+/g;

/**
 * The runs of characters which stay the same from one text to the other, in
 * order. The rest of the first text was deleted, and the rest of the second
 * inserted.
 */
export function matchText(text1: string, text2: string): Match[] {
	const lines = matchTokens(text1, text2, LINES);
	const matches = matchWithin(text1, text2, lines);
	const kept = keptLength(matches);
	if (lines.length && kept * 2 < Math.min(text1.length, text2.length)) {
		// Lines are no guide when most have changed. When a text is indented, for
		// one, its lines can equal what used to be other lines.
		const words = matchTokens(text1, text2, WORDS);
		if (keptLength(words) > kept) {
			return words;
		}
	}

	return matches;
}

function keptLength(matches: Match[]): number {
	return matches.reduce((sum, [, , length]) => sum + length, 0);
}

/** Adds the words which match between the lines which do. */
function matchWithin(text1: string, text2: string, lines: Match[]): Match[] {
	const matches: Match[] = [];
	const push = (start1: number, start2: number, length: number) => {
		const last = matches[matches.length - 1];
		if (last && last[0] + last[2] === start1 && last[1] + last[2] === start2) {
			last[2] += length;
		} else if (length) {
			matches.push([start1, start2, length]);
		}
	};

	let end1 = 0;
	let end2 = 0;
	// The changed lines before a run of the same ones.
	const pushWords = (start1: number, start2: number) => {
		if (end1 < start1 && end2 < start2) {
			const words = matchTokens(
				text1.slice(end1, start1),
				text2.slice(end2, start2),
				WORDS,
			);
			for (const [word1, word2, length] of words) {
				push(end1 + word1, end2 + word2, length);
			}
		}
	};

	for (const [start1, start2, length] of lines) {
		pushWords(start1, start2);
		push(start1, start2, length);
		end1 = start1 + length;
		end2 = start2 + length;
	}

	pushWords(text1.length, text2.length);
	return matches;
}

/** Matches whole tokens, and returns where they are in the texts. */
function matchTokens(text1: string, text2: string, pattern: RegExp): Match[] {
	const ids = new Map<string, number>();
	const tokenize = (text: string): [Int32Array, Int32Array] => {
		const tokens = text.match(pattern) || [];
		const values = new Int32Array(tokens.length);
		const starts = new Int32Array(tokens.length + 1);
		for (let i = 0; i < tokens.length; i++) {
			let id = ids.get(tokens[i]);
			if (id === undefined) {
				id = ids.size;
				ids.set(tokens[i], id);
			}

			values[i] = id;
			starts[i + 1] = starts[i] + tokens[i].length;
		}

		return [values, starts];
	};

	const [a, starts1] = tokenize(text1);
	const [b, starts2] = tokenize(text2);
	const matches: Match[] = [];
	matchRange(a, 0, a.length, b, 0, b.length, ids.size, matches);
	return matches.map(([i, j, length]) => [
		starts1[i],
		starts2[j],
		starts1[i + length] - starts1[i],
	]);
}

function matchRange(
	a: Int32Array,
	start1: number,
	end1: number,
	b: Int32Array,
	start2: number,
	end2: number,
	size: number,
	matches: Match[],
): void {
	let prefix = 0;
	while (
		start1 + prefix < end1 &&
		start2 + prefix < end2 &&
		a[start1 + prefix] === b[start2 + prefix]
	) {
		prefix++;
	}

	if (prefix) {
		matches.push([start1, start2, prefix]);
		start1 += prefix;
		start2 += prefix;
	}

	let suffix = 0;
	while (
		start1 < end1 - suffix &&
		start2 < end2 - suffix &&
		a[end1 - suffix - 1] === b[end2 - suffix - 1]
	) {
		suffix++;
	}

	end1 -= suffix;
	end2 -= suffix;
	while (start1 < end1 && start2 < end2) {
		const [found, reached1, reached2] = shortest(
			a,
			start1,
			end1,
			b,
			start2,
			end2,
		);
		// Too much has changed to look for the shortest edit. Line the sides up
		// by the tokens which each has once, and look between those. With none
		// of those, go on from as far as the search got.
		const anchors = reached1 === end1 && reached2 === end2
			? []
			: findAnchors(a, start1, end1, b, start2, end2, size);
		if (anchors.length) {
			for (const [i, j] of anchors) {
				matchRange(a, start1, i, b, start2, j, size, matches);
				matches.push([i, j, 1]);
				start1 = i + 1;
				start2 = j + 1;
			}
		} else {
			for (const match of found) {
				matches.push(match);
			}

			start1 = reached1;
			start2 = reached2;
		}
	}

	if (suffix) {
		matches.push([end1, end2, suffix]);
	}
}

/**
 * Myers' algorithm: "An O(ND) Difference Algorithm and Its Variations" (1986).
 * For each number of insertions and deletions, it finds how far along each
 * diagonal they can reach, until one reaches the end.
 *
 * @returns The matches of a shortest edit, and where it ends: before the end
 * of the range if it would take more than MAX_DISTANCE to get there.
 */
function shortest(
	a: Int32Array,
	start1: number,
	end1: number,
	b: Int32Array,
	start2: number,
	end2: number,
): [matches: Match[], reached1: number, reached2: number] {
	const length1 = end1 - start1;
	const length2 = end2 - start2;
	const max = Math.min(length1 + length2, MAX_DISTANCE);
	// How far into `a` the diagonal `k = x - y` has reached, at `k + offset`.
	const offset = max + 1;
	const reach = new Int32Array(2 * max + 3);
	// The part of `reach` which each distance started from.
	const trace: Int32Array[] = [];
	for (let d = 0; d <= max; d++) {
		trace.push(reach.slice(offset - d - 1, offset + d + 2));
		for (let k = -d; k <= d; k += 2) {
			let x = isInsertion(reach, offset, k, d)
				? reach[offset + k + 1]
				: reach[offset + k - 1] + 1;
			let y = x - k;
			while (x < length1 && y < length2 && a[start1 + x] === b[start2 + y]) {
				x++;
				y++;
			}

			reach[offset + k] = x;
			if (x >= length1 && y >= length2) {
				return [backtrack(trace, start1, end1, start2, end2), end1, end2];
			}
		}
	}

	let best1 = 0;
	let best2 = 0;
	for (let k = -max; k <= max; k += 2) {
		const x = reach[offset + k];
		const y = x - k;
		if (x <= length1 && y <= length2 && x + y > best1 + best2) {
			best1 = x;
			best2 = y;
		}
	}

	best1 += start1;
	best2 += start2;
	return [backtrack(trace, start1, best1, start2, best2), best1, best2];
}

/** Whether a path of `d` changes gets to diagonal `k` by an insertion. */
function isInsertion(
	reach: Int32Array,
	offset: number,
	k: number,
	d: number,
): boolean {
	return (
		k === -d || (k !== d && reach[offset + k - 1] < reach[offset + k + 1])
	);
}

function backtrack(
	trace: Int32Array[],
	start1: number,
	end1: number,
	start2: number,
	end2: number,
): Match[] {
	const matches: Match[] = [];
	let x = end1 - start1;
	let y = end2 - start2;
	for (let d = trace.length - 1; d >= 0; d--) {
		const reach = trace[d];
		const offset = d + 1;
		const k = x - y;
		const inserted = isInsertion(reach, offset, k, d);
		// Where this change left off, and the matches after it begin.
		const from = d === 0
			? 0
			: inserted ? reach[offset + k + 1] : reach[offset + k - 1] + 1;
		if (x > from) {
			matches.push([start1 + from, start2 + from - k, x - from]);
		}

		x = inserted ? from : from - 1;
		y = inserted ? from - k - 1 : from - k;
	}

	return matches.reverse();
}

/**
 * The tokens which each side has exactly once, leaving out any which are in a
 * different order: the longest increasing run of them.
 */
function findAnchors(
	a: Int32Array,
	start1: number,
	end1: number,
	b: Int32Array,
	start2: number,
	end2: number,
	size: number,
): Array<[number, number]> {
	// Where each token is, plus one: zero for nowhere, and -1 for many places.
	const find = (tokens: Int32Array, start: number, end: number) => {
		const places = new Int32Array(size);
		for (let i = start; i < end; i++) {
			places[tokens[i]] = places[tokens[i]] ? -1 : i + 1;
		}

		return places;
	};

	const places = find(b, start2, end2);
	const own = find(a, start1, end1);
	const pairs: Array<[number, number]> = [];
	// The last pair of the best run of each length, and the pair before each.
	const tails: number[] = [];
	const before: number[] = [];
	for (let i = start1; i < end1; i++) {
		const j = places[a[i]] - 1;
		if (own[a[i]] < 0 || j < 0) {
			continue;
		}

		let low = 0;
		let high = tails.length;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (pairs[tails[mid]][1] < j) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}

		before.push(low ? tails[low - 1] : -1);
		tails[low] = pairs.length;
		pairs.push([i, j]);
	}

	const anchors: Array<[number, number]> = [];
	for (let i = tails.length ? tails[tails.length - 1] : -1;
		i >= 0;
		i = before[i]) {
		anchors.push(pairs[i]);
	}

	return anchors.reverse();
}
