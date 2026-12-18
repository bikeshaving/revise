/**
 * A compact binary format for streams of messages.
 *
 * A stream is a version byte, then messages, each self-delimiting, so a stream
 * can be written and read a message at a time, and appended to. Each message
 * is encoded against what the stream has said before it, which predicts most
 * of it: a keystroke which follows the same copy's last keystroke takes one
 * byte and its text. Typing comes to two or three bytes a keystroke, where
 * JSON takes about seventy.
 *
 * Because each message depends on those before it, a stream must be read
 * whole and in order, as over a WebSocket or from a file. Messages which
 * may arrive in any order should each be a stream of their own.
 *
 * Text is WTF-8, which is UTF-8 able to hold a lone surrogate, so any string
 * survives. Positions and lengths count UTF-16 code units, as Edit does.
 *
 * The encoding is canonical: a message in a given stream has exactly one
 * encoding, so the bytes can be hashed or signed.
 *
 * ## Layout
 *
 * A `uint` is LEB128 (seven bits a byte, low first) of at most eight bytes,
 * and at most 2^53 - 1. An `int` is a first byte of a continuation bit, a
 * sign bit, and the low six bits of the magnitude, then the rest of the
 * magnitude as a uint if the continuation bit is set. A `text` is its length
 * in bytes as a uint, then the bytes.
 *
 * The context is a table of the copies the stream has named, in order, with
 * the clock of each copy's last message and, after its last edit, the caret
 * (just after its last change) and the length of the document. It also holds
 * the copy of the previous message.
 *
 * Each message starts with a header byte:
 *
 * - `1nnnnnnn`: the next keystroke. n + 1 bytes of text, inserted at the
 *   caret, by the copy of the previous message, with its next clock, whose
 *   parent is its last message, with the length it had.
 * - `010nnnnn`: the same, deleting n + 1 bytes of text just before the caret.
 * - `011xxxxx`: reserved.
 * - `00ffffff`: anything else, with the flags below.
 *
 * Then, for anything else:
 *
 * 1. Unless SITE, the copy: a uint k, which is the k-th copy in the table,
 *    or 0 followed by a text naming a new copy.
 * 2. Unless TICK, the clock: for a new copy a uint, else an int from the
 *    copy's last clock.
 * 3. Unless OWN, the parents, as ids (below).
 * 4. For a revert, the ids it reverts. For an edit, the number of changes as
 *    a uint, and for each change its position, then the text it deletes and
 *    the text it inserts. The first position is omitted with AT, else is an
 *    int from the caret if there is one, else a uint. Each later position is
 *    a uint: how far past the end of the previous deletion, less one. Then,
 *    unless LENGTH, the length of the document: an int from the copy's last
 *    length if there is one, else a uint past the end of the last deletion.
 *
 * A list of ids is a uint count of runs, then for each run the copy (as
 * above), how far the run starts below the message's clock as an int, and
 * the number of ids in the run, less one, as a uint. A run is consecutive
 * clocks from one copy.
 */
import {Edit} from "./edit.js";
import type {EditId, StateMessage} from "./merge.js";

/** The version byte which starts every stream. */
export const FORMAT_VERSION = 1;

/** Thrown for bytes which are not a valid stream. */
export class FormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FormatError";
	}
}

const _context = Symbol.for("MessageEncoder._context");
const _started = Symbol.for("MessageEncoder._started");
const _pending = Symbol.for("MessageDecoder._pending");
const _failed = Symbol.for("MessageDecoder._failed");

/** Thrown inside the decoder when a message runs past the bytes it has. */
const TRUNCATED = new FormatError("Truncated");

// Header bits.
const TYPED = 0x80;
const ERASED = 0x40;
const RESERVED = 0x60;
const REVERT = 0x01;
// The same copy as the previous message.
const SITE = 0x02;
// The clock is one more than the copy's last.
const TICK = 0x04;
// The only parent is the copy's last message.
const OWN = 0x08;
// The first change is at the copy's caret.
const AT = 0x10;
// The length is the copy's last length.
const LENGTH = 0x20;

const MAX_TYPED = 0x80;
const MAX_ERASED = 0x20;

/** What a stream has said about one copy. */
interface Copy {
	index: number;
	clock: number;
	caret: number | undefined;
	length: number | undefined;
}

/** What a stream has said so far, which predicts what comes next. */
class Context {
	copies: Map<string, Copy>;
	names: string[];
	previous: string | undefined;

	constructor() {
		this.copies = new Map();
		this.names = [];
		this.previous = undefined;
	}

	add(site: string): Copy {
		const copy: Copy = {
			index: this.names.length,
			clock: 0,
			caret: undefined,
			length: undefined,
		};
		this.copies.set(site, copy);
		this.names.push(site);
		return copy;
	}

	/** Forgets the copies named after the first `count`. */
	truncate(count: number): void {
		for (const site of this.names.splice(count)) {
			this.copies.delete(site);
		}
	}

	/** Takes in a message, once it is encoded or decoded. */
	record(message: StateMessage): void {
		const [clock, site] = message.id;
		const copy = this.copies.get(site)!;
		copy.clock = clock;
		const parts = message.edit;
		if (parts) {
			let shift = 0;
			for (let i = 0; i < parts.length - 1; i += 3) {
				const deleted = (parts[i + 1] as string).length;
				const inserted = (parts[i + 2] as string).length;
				copy.caret = (parts[i] as number) + shift + inserted;
				shift += inserted - deleted;
			}

			copy.length = (parts[parts.length - 1] as number) + shift;
		} else {
			copy.caret = undefined;
			copy.length = undefined;
		}

		this.previous = site;
	}
}

class Writer {
	buffer: Uint8Array;
	size: number;

	constructor() {
		this.buffer = new Uint8Array(64);
		this.size = 0;
	}

	reserve(count: number): void {
		if (this.size + count > this.buffer.length) {
			const next = new Uint8Array(
				Math.max(this.buffer.length * 2, this.size + count),
			);
			next.set(this.buffer.subarray(0, this.size));
			this.buffer = next;
		}
	}

	byte(b: number): void {
		this.reserve(1);
		this.buffer[this.size++] = b;
	}

	bytes(b: Uint8Array): void {
		this.reserve(b.length);
		this.buffer.set(b, this.size);
		this.size += b.length;
	}

	uint(n: number): void {
		if (!Number.isSafeInteger(n) || n < 0) {
			throw new RangeError(`Cannot encode ${n}`);
		}

		while (n >= 0x80) {
			this.byte((n % 0x80) | 0x80);
			n = Math.floor(n / 0x80);
		}

		this.byte(n);
	}

	int(n: number): void {
		if (!Number.isSafeInteger(n)) {
			throw new RangeError(`Cannot encode ${n}`);
		}

		const sign = n < 0 ? 0x40 : 0;
		const m = Math.abs(n);
		if (m < 0x40) {
			this.byte(sign | m);
		} else {
			this.byte(0x80 | sign | (m % 0x40));
			this.uint(Math.floor(m / 0x40));
		}
	}

	text(s: string): void {
		const b = wtf8(s);
		this.uint(b.length);
		this.bytes(b);
	}
}

class Reader {
	bytes: Uint8Array;
	at: number;

	constructor(bytes: Uint8Array, at = 0) {
		this.bytes = bytes;
		this.at = at;
	}

	get done(): boolean {
		return this.at >= this.bytes.length;
	}

	byte(): number {
		if (this.at >= this.bytes.length) {
			throw TRUNCATED;
		}

		return this.bytes[this.at++];
	}

	take(count: number): Uint8Array {
		if (this.at + count > this.bytes.length) {
			throw TRUNCATED;
		}

		return this.bytes.subarray(this.at, (this.at += count));
	}

	uint(): number {
		let n = 0;
		let scale = 1;
		for (let k = 0; ; k++) {
			if (k === 8) {
				throw new FormatError("Number too long");
			}

			const b = this.byte();
			n += (b & 0x7f) * scale;
			if (!(b & 0x80)) {
				break;
			}

			scale *= 0x80;
		}

		if (!Number.isSafeInteger(n)) {
			throw new FormatError("Number too large");
		}

		return n;
	}

	int(): number {
		const b = this.byte();
		let m = b & 0x3f;
		if (b & 0x80) {
			const rest = this.uint();
			if (rest > (Number.MAX_SAFE_INTEGER - m) / 0x40) {
				throw new FormatError("Number too large");
			}

			m += rest * 0x40;
		}

		return b & 0x40 ? -m : m;
	}

	text(): string {
		return unwtf8(this.take(this.uint()));
	}
}

const encoder = new TextEncoder();
const strict = new TextDecoder("utf-8", {fatal: true});

/** Encodes a string as WTF-8: UTF-8, with a lone surrogate as if a code point. */
function wtf8(s: string): Uint8Array {
	if (s.isWellFormed()) {
		return encoder.encode(s);
	}

	const out: number[] = [];
	for (let i = 0; i < s.length; i++) {
		let c = s.charCodeAt(i);
		if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) {
			const d = s.charCodeAt(i + 1);
			if (d >= 0xdc00 && d < 0xe000) {
				c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
				i++;
			}
		}

		if (c < 0x80) {
			out.push(c);
		} else if (c < 0x800) {
			out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
		} else if (c < 0x10000) {
			out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
		} else {
			out.push(
				0xf0 | (c >> 18),
				0x80 | ((c >> 12) & 0x3f),
				0x80 | ((c >> 6) & 0x3f),
				0x80 | (c & 0x3f),
			);
		}
	}

	return Uint8Array.from(out);
}

const MINIMUM = [0, 0x80, 0x800, 0x10000];

/** Decodes WTF-8, rejecting anything which `wtf8` would not have written. */
function unwtf8(b: Uint8Array): string {
	try {
		return strict.decode(b);
	} catch (err) {
		// Lone surrogates, or bad bytes.
		if (!(err instanceof TypeError)) {
			throw err;
		}
	}

	let s = "";
	let high = false;
	for (let i = 0; i < b.length;) {
		const x = b[i];
		const need = x < 0x80
			? 0
			: x >= 0xc2 && x < 0xe0
? 1
			: x >= 0xe0 && x < 0xf0 ? 2 : x >= 0xf0 && x < 0xf5 ? 3 : -1;
		if (need < 0 || i + need >= b.length) {
			throw new FormatError("Bad text");
		}

		let c = need === 0 ? x : x & (0x3f >> need);
		for (let k = 1; k <= need; k++) {
			const y = b[i + k];
			if ((y & 0xc0) !== 0x80) {
				throw new FormatError("Bad text");
			}

			c = (c << 6) | (y & 0x3f);
		}

		if (c < MINIMUM[need] || c > 0x10ffff) {
			throw new FormatError("Bad text");
		}

		// A pair is written as one four-byte sequence, never as two halves.
		const low = c >= 0xdc00 && c < 0xe000;
		if (low && high) {
			throw new FormatError("Bad text");
		}

		high = c >= 0xd800 && c < 0xdc00;
		s += String.fromCodePoint(c);
		i += need + 1;
	}

	return s;
}

function checkEdit(parts: Array<string | number>): void {
	try {
		new Edit(parts);
	} catch (err) {
		throw new FormatError(`Bad edit: ${(err as Error).message}`);
	}
}

function writeCopy(w: Writer, context: Context, site: string): void {
	const copy = context.copies.get(site);
	if (copy) {
		w.uint(copy.index + 1);
	} else {
		w.uint(0);
		w.text(site);
		context.add(site);
	}
}

/** Reads a copy, and whether this names it for the first time. */
function readCopy(r: Reader, context: Context): [string, boolean] {
	const k = r.uint();
	if (k === 0) {
		const site = r.text();
		if (context.copies.has(site)) {
			throw new FormatError("Copy named twice");
		}

		context.add(site);
		return [site, true];
	} else if (k > context.names.length) {
		throw new FormatError("No such copy");
	}

	return [context.names[k - 1], false];
}

function writeIds(
	w: Writer,
	context: Context,
	clock: number,
	ids: EditId[],
): void {
	const runs: Array<[start: EditId, count: number]> = [];
	for (const id of ids) {
		const last = runs[runs.length - 1];
		if (last && last[0][1] === id[1] && last[0][0] + last[1] === id[0]) {
			last[1]++;
		} else {
			runs.push([id, 1]);
		}
	}

	w.uint(runs.length);
	for (const [[start, site], count] of runs) {
		writeCopy(w, context, site);
		w.int(clock - start);
		w.uint(count - 1);
	}
}

function readIds(r: Reader, context: Context, clock: number): EditId[] {
	const ids: EditId[] = [];
	for (let runs = r.uint(); runs > 0; runs--) {
		const [site] = readCopy(r, context);
		const start = clock - r.int();
		const count = r.uint() + 1;
		if (start < 0 || !Number.isSafeInteger(start + count - 1)) {
			throw new FormatError("Bad id");
		}

		for (let k = 0; k < count; k++) {
			ids.push([start + k, site]);
		}
	}

	return ids;
}

function isOnly(ids: EditId[], clock: number, site: string): boolean {
	return ids.length === 1 && ids[0][0] === clock && ids[0][1] === site;
}

function writeMessage(
	w: Writer,
	context: Context,
	message: StateMessage,
): void {
	const {id: [clock, site], parents, edit: parts, revert} = message;
	if (revert ? parts : !parts) {
		throw new TypeError("A message has either an edit or a revert");
	} else if (parts) {
		// Throws for parts which are not an edit.
		new Edit(parts);
	}

	const copy = context.copies.get(site);
	const same = context.previous === site;
	const tick = !!copy && clock === copy.clock + 1;
	const own = !!copy && isOnly(parents, copy.clock, site);
	if (
		same &&
		tick &&
		own &&
		parts &&
		parts.length === 4 &&
		copy!.caret !== undefined &&
		parts[3] === copy!.length
	) {
		const [position, deleted, inserted] = parts as [number, string, string];
		if (!deleted && inserted && position === copy!.caret) {
			const b = wtf8(inserted);
			if (b.length <= MAX_TYPED) {
				w.byte(TYPED | (b.length - 1));
				w.bytes(b);
				context.record(message);
				return;
			}
		} else if (
			deleted && !inserted && position + deleted.length === copy!.caret
		) {
			const b = wtf8(deleted);
			if (b.length <= MAX_ERASED) {
				w.byte(ERASED | (b.length - 1));
				w.bytes(b);
				context.record(message);
				return;
			}
		}
	}

	let header =
		(revert ? REVERT : 0) |
		(same ? SITE : 0) |
		(tick ? TICK : 0) |
		(own ? OWN : 0);
	if (parts) {
		if (parts.length > 1 && copy?.caret === parts[0]) {
			header |= AT;
		}

		if (copy?.length !== undefined && copy.length === parts[parts.length - 1]) {
			header |= LENGTH;
		}
	}

	w.byte(header);
	if (!same) {
		writeCopy(w, context, site);
	}

	if (!tick) {
		if (copy) {
			w.int(clock - copy.clock);
		} else {
			w.uint(clock);
		}
	}

	if (!own) {
		writeIds(w, context, clock, parents);
	}

	if (revert) {
		writeIds(w, context, clock, revert);
	} else {
		w.uint((parts!.length - 1) / 3);
		let end = 0;
		for (let i = 0; i < parts!.length - 1; i += 3) {
			const position = parts![i] as number;
			const deleted = parts![i + 1] as string;
			if (i > 0) {
				w.uint(position - end - 1);
			} else if (!(header & AT)) {
				if (copy?.caret === undefined) {
					w.uint(position);
				} else {
					w.int(position - copy.caret);
				}
			}

			w.text(deleted);
			w.text(parts![i + 2] as string);
			end = position + deleted.length;
		}

		const length = parts![parts!.length - 1] as number;
		if (!(header & LENGTH)) {
			if (copy?.length === undefined) {
				w.uint(length - end);
			} else {
				w.int(length - copy.length);
			}
		}
	}

	context.record(message);
}

function readMessage(r: Reader, context: Context): StateMessage {
	const header = r.byte();
	if (header & TYPED || (header & RESERVED) === ERASED) {
		const site = context.previous;
		const copy = site === undefined ? undefined : context.copies.get(site)!;
		if (!copy || copy.caret === undefined || copy.length === undefined) {
			throw new FormatError("No keystroke to follow");
		}

		const typed = !!(header & TYPED);
		const text = unwtf8(r.take((header & (typed ? 0x7f : 0x1f)) + 1));
		const parts = typed
			? [copy.caret, "", text, copy.length]
			: [copy.caret - text.length, text, "", copy.length];
		checkEdit(parts);
		const message: StateMessage = {
			id: [copy.clock + 1, site!],
			parents: [[copy.clock, site!]],
			edit: parts,
		};
		context.record(message);
		return message;
	} else if ((header & RESERVED) === RESERVED) {
		throw new FormatError("Reserved header");
	}

	const isRevert = !!(header & REVERT);
	if (isRevert && header & (AT | LENGTH)) {
		throw new FormatError("Bad header");
	}

	let site: string;
	let fresh = false;
	if (header & SITE) {
		if (context.previous === undefined) {
			throw new FormatError("No previous copy");
		}

		site = context.previous;
	} else {
		[site, fresh] = readCopy(r, context);
	}

	const copy = context.copies.get(site)!;
	if (fresh && header & (TICK | OWN)) {
		throw new FormatError("Bad header");
	}

	const clock = header & TICK
		? copy.clock + 1
		: fresh ? r.uint() : copy.clock + r.int();
	if (!Number.isSafeInteger(clock) || clock < 0) {
		throw new FormatError("Bad clock");
	}

	const parents: EditId[] = header & OWN
		? [[copy.clock, site]]
		: readIds(r, context, clock);
	const message: StateMessage = {id: [clock, site], parents};
	if (isRevert) {
		message.revert = readIds(r, context, clock);
	} else {
		const parts: Array<string | number> = [];
		const count = r.uint();
		if (header & AT && (count === 0 || copy.caret === undefined)) {
			throw new FormatError("Bad header");
		} else if (header & LENGTH && copy.length === undefined) {
			throw new FormatError("Bad header");
		}

		let end = 0;
		for (let i = 0; i < count; i++) {
			const position = i > 0
				? end + 1 + r.uint()
				: header & AT
? copy.caret!
				: copy.caret === undefined ? r.uint() : copy.caret + r.int();
			const deleted = r.text();
			parts.push(position, deleted, r.text());
			end = position + deleted.length;
		}

		parts.push(
			header & LENGTH
				? copy.length!
				: copy.length === undefined ? end + r.uint() : copy.length + r.int(),
		);
		checkEdit(parts);
		message.edit = parts;
	}

	context.record(message);
	return message;
}

/**
 * Encodes messages as one stream, a call at a time: the bytes of each call
 * follow those of the calls before. Use one encoder for each stream, such as
 * a connection or a file, and a new one for a new stream.
 */
export class MessageEncoder {
	declare [_context]: Context;
	declare [_started]: boolean;

	constructor() {
		this[_context] = new Context();
		this[_started] = false;
	}

	/**
	 * The bytes for the given messages, which follow those of the calls before.
	 * If a message cannot be encoded, this throws, and the stream stays as it
	 * was before the call.
	 */
	encode(messages: StateMessage | Iterable<StateMessage>): Uint8Array {
		const w = new Writer();
		const context = this[_context];
		const count = context.names.length;
		const saved = Array.from(context.copies.values(), (copy) => ({...copy}));
		const previous = context.previous;
		try {
			if (!this[_started]) {
				w.byte(FORMAT_VERSION);
			}

			for (const message of Symbol.iterator in messages
				? messages as Iterable<StateMessage>
				: [messages as StateMessage]) {
				writeMessage(w, context, message);
			}
		} catch (err) {
			context.truncate(count);
			for (const copy of saved) {
				Object.assign(context.copies.get(context.names[copy.index])!, copy);
			}

			context.previous = previous;
			throw err;
		}

		this[_started] = true;
		return w.buffer.slice(0, w.size);
	}
}

/**
 * Decodes a stream, in pieces of any size: a message split between pieces is
 * kept until the rest arrives. Use one decoder for each stream.
 */
export class MessageDecoder {
	declare [_context]: Context;
	declare [_started]: boolean;
	declare [_pending]: Uint8Array;
	declare [_failed]: boolean;

	constructor() {
		this[_context] = new Context();
		this[_started] = false;
		this[_pending] = new Uint8Array(0);
		this[_failed] = false;
	}

	/** How many bytes the decoder holds of a message it has not finished. */
	get buffered(): number {
		return this[_pending].length;
	}

	/**
	 * The messages which the given bytes complete. Throws a FormatError for
	 * bytes which are not a valid stream, after which the decoder cannot go on.
	 */
	decode(bytes: Uint8Array): StateMessage[] {
		if (this[_failed]) {
			throw new FormatError("The stream had an error");
		}

		const pending = this[_pending];
		let input = bytes;
		if (pending.length) {
			input = new Uint8Array(pending.length + bytes.length);
			input.set(pending);
			input.set(bytes, pending.length);
		}

		const r = new Reader(input);
		const messages: StateMessage[] = [];
		if (!this[_started] && !r.done) {
			const version = r.byte();
			if (version !== FORMAT_VERSION) {
				this[_failed] = true;
				throw new FormatError(`Unknown version ${version}`);
			}

			this[_started] = true;
		}

		const context = this[_context];
		while (!r.done) {
			const at = r.at;
			const count = context.names.length;
			try {
				messages.push(readMessage(r, context));
			} catch (err) {
				if (err !== TRUNCATED) {
					this[_failed] = true;
					throw err;
				}

				// The rest of the message is still to come. Only naming a copy
				// changes the context before a message is read whole.
				context.truncate(count);
				r.at = at;
				break;
			}
		}

		this[_pending] = input.slice(r.at);
		return messages;
	}
}

/** Encodes messages as a stream of their own. */
export function encodeMessages(
	messages: StateMessage | Iterable<StateMessage>,
): Uint8Array {
	return new MessageEncoder().encode(messages);
}

/** Decodes a whole stream. */
export function decodeMessages(bytes: Uint8Array): StateMessage[] {
	const decoder = new MessageDecoder();
	const messages = decoder.decode(bytes);
	if (decoder.buffered || !bytes.length) {
		throw new FormatError("Truncated");
	}

	return messages;
}
