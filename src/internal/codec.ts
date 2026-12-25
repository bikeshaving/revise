/**
 * A compact binary format for streams of messages, specified in
 * docs/format.md.
 *
 * A stream is a version byte, then items, each self-delimiting, so a stream
 * can be written and read an item at a time, and appended to. Each message
 * is encoded against what the stream has said before it, which predicts most
 * of it: a keystroke which follows the same copy's last keystroke takes one
 * byte and its text. Typing comes to two or three bytes a keystroke, where
 * JSON takes about seventy.
 *
 * Because each item depends on those before it, a stream must be read whole
 * and in order, as over a WebSocket or from a file. Messages which may
 * arrive in any order should each be a stream of their own.
 */
import {Edit} from "../edit.js";
import {checkClock, checkPresence} from "./message.js";
import type {EditId, StateMessage, StatePresence} from "./message.js";

/** The version byte which starts every stream. */
export const FORMAT_VERSION = 1;

/**
 * What a saved history starts with, before its stream: 0xED, then "EDITS",
 * "\r\n", a zero byte and "\n". It is not valid UTF-8, 0xED is never a
 * version, the line endings show whether a tool has converted them, and the
 * zero byte has Git take the file for binary.
 */
const SIGNATURE = Uint8Array.of(
	0xed,
	0x45,
	0x44,
	0x49,
	0x54,
	0x53,
	0x0d,
	0x0a,
	0x00,
	0x0a,
);

/** Thrown for bytes which are not a valid stream. */
export class FormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FormatError";
	}
}

const _context = Symbol.for("MessageEncoder._context");
const _started = Symbol.for("MessageEncoder._started");
const _file = Symbol.for("MessageEncoder._file");
const _pending = Symbol.for("MessageDecoder._pending");
const _failed = Symbol.for("MessageDecoder._failed");
const _count = Symbol.for("MessageDecoder._count");
const _onCheckpoint = Symbol.for("MessageDecoder._onCheckpoint");
const _onPresence = Symbol.for("MessageDecoder._onPresence");

/** Thrown inside the decoder when an item runs past the bytes it has. */
const TRUNCATED = new FormatError("Truncated");

// Header bytes: 1nnnnnnn, 010nnnnn, 011kkkkk and 00ffffff.
const TYPED = 0x80;
const ERASED = 0x40;
const RECORD = 0x60;
const KIND = 0xe0;

// Flags of a general message.
const REVERT = 0x01;
// The same copy as the previous message.
const SITE = 0x02;
// The only parent is the copy's last message.
const OWN = 0x04;
// The first change is at the copy's caret.
const AT = 0x08;
// The length is the copy's last length.
const LENGTH = 0x10;
// Must be clear.
const SPARE = 0x20;

// Kinds of record.
const TIME = 0;
const AUTHOR = 1;
// Reserved: 2 for padding.
const PRESENCE = 3;
const SOURCE = 4;
const CHECKPOINT = 5;

/**
 * A server's word for what a history held at a time: the first `count`
 * messages, which hash to `hash`, signed with `key`. See provenance.ts,
 * which makes and checks them.
 */
export interface Checkpoint {
	/** Which history: its document's id. */
	document: string;

	/** How many messages, from the start of the history, it covers. */
	count: number;

	/** When, by the server's clock, in milliseconds since 1970. */
	time: number;

	/** The hash of the history so far. */
	hash: Uint8Array;

	/** The public key which signed it. */
	key: Uint8Array;

	signature: Uint8Array;
}

const MAX_TYPED = 0x80;
const MAX_ERASED = 0x20;

/** What a stream has said about one copy. */
interface Copy {
	index: number;

	/** The clock of the copy's last message, or 0. */
	clock: number;

	/** The highest clock of the copy's edits which the stream has named. */
	named: number;

	/** After the copy's last edit, the caret and the document's length. */
	caret: number | undefined;
	length: number | undefined;
	author: string | undefined;
	source: string | undefined;
}

/** What a stream has said so far, which predicts what comes next. */
class Context {
	copies: Map<string, Copy>;
	names: string[];
	previous: string | undefined;
	time: number | undefined;

	constructor() {
		this.copies = new Map();
		this.names = [];
		this.previous = undefined;
		this.time = undefined;
	}

	add(site: string): Copy {
		const copy: Copy = {
			index: this.names.length,
			clock: 0,
			named: 0,
			caret: undefined,
			length: undefined,
			author: undefined,
			source: undefined,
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

	name([clock, site]: EditId): void {
		const copy = this.copies.get(site)!;
		copy.named = Math.max(copy.named, clock);
	}

	/** Takes in a message, once it is encoded or decoded whole. */
	record(message: StateMessage): void {
		const [clock, site] = message.id;
		const copy = this.copies.get(site)!;
		copy.clock = clock;
		this.name(message.id);
		for (const id of message.parents) {
			this.name(id);
		}

		for (const id of message.revert ?? []) {
			this.name(id);
		}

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

	/** Copies what can change, to put back if encoding fails. */
	save(): () => void {
		const count = this.names.length;
		const copies = Array.from(this.copies.values(), (copy) => ({...copy}));
		const {previous, time} = this;
		return () => {
			this.truncate(count);
			for (const copy of copies) {
				Object.assign(this.copies.get(this.names[copy.index])!, copy);
			}

			this.previous = previous;
			this.time = time;
		};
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
		this.blob(wtf8(s));
	}

	/** Bytes, after their length. */
	blob(b: Uint8Array): void {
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

	blob(): Uint8Array {
		return this.take(this.uint()).slice();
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

// A copy which the stream has not named joins the table, unless `aside`.
function writeCopy(
	w: Writer,
	context: Context,
	site: string,
	aside = false,
): void {
	const copy = context.copies.get(site);
	if (copy) {
		w.uint(copy.index + 1);
	} else {
		w.uint(0);
		w.text(site);
		if (!aside) {
			context.add(site);
		}
	}
}

function readCopy(r: Reader, context: Context, aside = false): string {
	const k = r.uint();
	if (k === 0) {
		const site = r.text();
		if (context.copies.has(site)) {
			throw new FormatError("Copy named twice");
		}

		if (!aside) {
			context.add(site);
		}

		return site;
	} else if (k > context.names.length) {
		throw new FormatError("No such copy");
	}

	return context.names[k - 1];
}

function checkIds(ids: EditId[]): void {
	for (const [clock, site] of ids) {
		if (!Number.isSafeInteger(clock) || clock < 1 || typeof site !== "string") {
			throw new TypeError(`Bad id: ${JSON.stringify([clock, site])}`);
		}
	}
}

// Ids are runs of consecutive clocks from one copy, each starting from the
// highest clock of that copy the stream had named before the message.
function writeIds(
	w: Writer,
	context: Context,
	ids: EditId[],
	aside = false,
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
		writeCopy(w, context, site, aside);
		w.int((context.copies.get(site)?.named ?? 0) - start);
		w.uint(count - 1);
	}
}

function readIds(r: Reader, context: Context, aside = false): EditId[] {
	const ids: EditId[] = [];
	for (let runs = r.uint(); runs > 0; runs--) {
		const site = readCopy(r, context, aside);
		const start = (context.copies.get(site)?.named ?? 0) - r.int();
		const count = r.uint() + 1;
		if (start < 1 || !Number.isSafeInteger(start + count - 1)) {
			throw new FormatError("Bad id");
		}

		for (let k = 0; k < count; k++) {
			ids.push([start + k, site]);
		}
	}

	return ids;
}

function writeRecord(w: Writer, kind: number, payload: Writer): void {
	w.byte(RECORD | kind);
	w.uint(payload.size);
	w.bytes(payload.buffer.subarray(0, payload.size));
}

/** A record of a copy and some text about it, or none. */
function writeCopyText(
	w: Writer,
	context: Context,
	kind: number,
	site: string,
	text: string | undefined,
): void {
	const payload = new Writer();
	writeCopy(payload, context, site);
	if (text !== undefined) {
		payload.text(text);
	}

	writeRecord(w, kind, payload);
}

function writeCheckpoint(w: Writer, checkpoint: Checkpoint): void {
	const {document, count, time, hash, key, signature} = checkpoint;
	const payload = new Writer();
	payload.text(document);
	payload.uint(count);
	payload.uint(time);
	payload.blob(hash);
	payload.blob(key);
	payload.blob(signature);
	writeRecord(w, CHECKPOINT, payload);
}

const DIRECTIONS = ["none", "forward", "backward"] as const;

// A presence changes nothing in the context, so that the messages around it
// are encoded as they would be without it.
function writePresence(
	w: Writer,
	context: Context,
	presence: StatePresence,
): void {
	checkPresence(presence);
	const {id, seq, parents, selection, author} = presence;
	checkIds(parents);
	const payload = new Writer();
	writeCopy(payload, context, id, true);
	payload.uint(seq);
	writeIds(payload, context, parents, true);
	if (selection) {
		payload.uint(DIRECTIONS.indexOf(selection.direction) + 1);
		payload.uint(selection.start);
		payload.uint(selection.end - selection.start);
	} else {
		payload.uint(0);
	}

	if (author !== undefined) {
		payload.text(author);
	}

	writeRecord(w, PRESENCE, payload);
}

function readPresence(r: Reader, context: Context): StatePresence {
	const id = readCopy(r, context, true);
	const seq = r.uint();
	const parents = readIds(r, context, true);
	const kind = r.uint();
	if (kind > DIRECTIONS.length) {
		throw new FormatError("Bad direction");
	}

	let selection: StatePresence["selection"] = null;
	if (kind > 0) {
		const start = r.uint();
		const end = start + r.uint();
		if (!Number.isSafeInteger(end)) {
			throw new FormatError("Number too large");
		}

		selection = {start, end, direction: DIRECTIONS[kind - 1]};
	}

	const presence: StatePresence = {id, seq, parents, selection};
	if (!r.done) {
		presence.author = r.text();
	}

	return presence;
}

function isOnly(ids: EditId[], clock: number, site: string): boolean {
	return ids.length === 1 && ids[0][0] === clock && ids[0][1] === site;
}

function writeMessage(
	w: Writer,
	context: Context,
	message: StateMessage,
): void {
	const {id: [, site], parents, edit: parts, revert, time, author, source} =
		message;
	if (revert ? parts : !parts) {
		throw new TypeError("A message has either an edit or a revert");
	} else if (parts) {
		// Throws for parts which are not an edit.
		new Edit(parts);
	} else {
		checkIds(revert!);
	}

	checkIds([message.id, ...parents]);
	checkClock(message);
	if (time !== undefined && (!Number.isSafeInteger(time) || time < 0)) {
		throw new TypeError(`Bad time: ${time}`);
	} else if (author !== undefined && typeof author !== "string") {
		throw new TypeError(`Bad author: ${author}`);
	} else if (source !== undefined && typeof source !== "string") {
		throw new TypeError(`Bad source: ${source}`);
	}

	// Records, for what the stream has not said yet.
	if (author !== context.copies.get(site)?.author) {
		writeCopyText(w, context, AUTHOR, site, author);
		context.copies.get(site)!.author = author;
	}

	if (source !== context.copies.get(site)?.source) {
		writeCopyText(w, context, SOURCE, site, source);
		context.copies.get(site)!.source = source;
	}

	if (time !== context.time) {
		const payload = new Writer();
		if (time !== undefined) {
			if (context.time === undefined) {
				payload.uint(time);
			} else {
				payload.int(time - context.time);
			}
		}

		writeRecord(w, TIME, payload);
		context.time = time;
	}

	const copy = context.copies.get(site);
	const same = context.previous === site;
	const own = !!copy && copy.clock > 0 && isOnly(parents, copy.clock, site);
	if (
		same &&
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

	let header = (revert ? REVERT : 0) | (same ? SITE : 0) | (own ? OWN : 0);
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

	if (!own) {
		writeIds(w, context, parents);
	}

	if (revert) {
		writeIds(w, context, revert);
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

/**
 * Reads a record, which says something about the messages after it, and
 * returns it if it stands on its own: a checkpoint, or a presence.
 */
function readRecord(
	r: Reader,
	context: Context,
	kind: number,
): Checkpoint | StatePresence | undefined {
	const payload = new Reader(r.take(r.uint()));
	try {
		switch (kind) {
			case TIME: {
				let time: number | undefined;
				if (!payload.done) {
					time = context.time === undefined
						? payload.uint()
						: context.time + payload.int();
					if (time < 0) {
						throw new FormatError("Bad time");
					}
				}

				if (!payload.done) {
					throw new FormatError("Bad record");
				}

				context.time = time;
				break;
			}

			case AUTHOR:
			case SOURCE: {
				const site = readCopy(payload, context);
				const text = payload.done ? undefined : payload.text();
				if (!payload.done) {
					throw new FormatError("Bad record");
				}

				context.copies.get(site)![kind === AUTHOR ? "author" : "source"] = text;
				break;
			}

			case CHECKPOINT: {
				const checkpoint: Checkpoint = {
					document: payload.text(),
					count: payload.uint(),
					time: payload.uint(),
					hash: payload.blob(),
					key: payload.blob(),
					signature: payload.blob(),
				};
				if (!payload.done) {
					throw new FormatError("Bad record");
				}

				return checkpoint;
			}

			case PRESENCE: {
				const presence = readPresence(payload, context);
				if (!payload.done) {
					throw new FormatError("Bad record");
				}

				return presence;
			}

			// Records of other kinds, from later versions, are skipped.
		}
	} catch (err) {
		// A record has all its bytes, so one which runs out is malformed.
		throw err === TRUNCATED ? new FormatError("Bad record") : err;
	}

	return undefined;
}

/** Reads a message, or a record, as readRecord does. */
function readItem(
	r: Reader,
	context: Context,
): StateMessage | Checkpoint | StatePresence | undefined {
	const header = r.byte();
	let message: StateMessage;
	if (header & TYPED || (header & KIND) === ERASED) {
		const site = context.previous;
		const copy = site === undefined ? undefined : context.copies.get(site)!;
		if (
			!copy ||
			copy.clock === 0 ||
			copy.caret === undefined ||
			copy.length === undefined
		) {
			throw new FormatError("No keystroke to follow");
		}

		const typed = !!(header & TYPED);
		const text = unwtf8(r.take((header & (typed ? 0x7f : 0x1f)) + 1));
		const parts = typed
			? [copy.caret, "", text, copy.length]
			: [copy.caret - text.length, text, "", copy.length];
		checkEdit(parts);
		message = {
			id: [copy.clock + 1, site!],
			parents: [[copy.clock, site!]],
			edit: parts,
		};
	} else if ((header & KIND) === RECORD) {
		return readRecord(r, context, header & 0x1f);
	} else {
		message = readGeneral(r, context, header);
	}

	const site = message.id[1];
	if (context.time !== undefined) {
		message.time = context.time;
	}

	const {author, source} = context.copies.get(site)!;
	if (author !== undefined) {
		message.author = author;
	}

	if (source !== undefined) {
		message.source = source;
	}

	context.record(message);
	return message;
}

function readGeneral(
	r: Reader,
	context: Context,
	header: number,
): StateMessage {
	const isRevert = !!(header & REVERT);
	if (header & SPARE || (isRevert && header & (AT | LENGTH))) {
		throw new FormatError("Bad header");
	}

	let site: string;
	if (header & SITE) {
		if (context.previous === undefined) {
			throw new FormatError("No previous copy");
		}

		site = context.previous;
	} else {
		site = readCopy(r, context);
	}

	const copy = context.copies.get(site)!;
	if (header & OWN && copy.clock === 0) {
		throw new FormatError("No last message");
	}

	const parents: EditId[] = header & OWN
		? [[copy.clock, site]]
		: readIds(r, context);
	let clock = 1;
	for (const [parent] of parents) {
		clock = Math.max(clock, parent + 1);
	}

	if (!Number.isSafeInteger(clock)) {
		throw new FormatError("Bad clock");
	}

	const message: StateMessage = {id: [clock, site], parents};
	if (isRevert) {
		message.revert = readIds(r, context);
		return message;
	}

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
	return message;
}

export interface MessageEncoderOptions {
	/**
	 * Whether the stream is a file, such as `essay.md.edits`, which starts with
	 * a signature that tells what it is. Not for connections.
	 */
	file?: boolean;
}

/** Writes what comes before the first item of a stream. */
function writeStart(w: Writer, file: boolean): void {
	if (file) {
		w.bytes(SIGNATURE);
	}

	w.byte(FORMAT_VERSION);
}

/**
 * Encodes messages as one stream, a call at a time: the bytes of each call
 * follow those of the calls before. Use one encoder for each stream, such as
 * a connection or a file, and a new one for a new stream.
 */
export class MessageEncoder {
	declare [_context]: Context;
	declare [_started]: boolean;
	declare [_file]: boolean;

	constructor(options?: MessageEncoderOptions) {
		this[_context] = new Context();
		this[_started] = false;
		this[_file] = !!options?.file;
	}

	/**
	 * The bytes for the given messages, which follow those of the calls before.
	 * If a message cannot be encoded, this throws, and the stream stays as it
	 * was before the call.
	 */
	encode(messages: StateMessage | Iterable<StateMessage>): Uint8Array {
		const w = new Writer();
		const context = this[_context];
		const restore = context.save();
		try {
			if (!this[_started]) {
				writeStart(w, this[_file]);
			}

			for (const message of Symbol.iterator in messages
				? messages as Iterable<StateMessage>
				: [messages as StateMessage]) {
				writeMessage(w, context, message);
			}
		} catch (err) {
			restore();
			throw err;
		}

		this[_started] = true;
		return w.buffer.slice(0, w.size);
	}

	/**
	 * The bytes for a checkpoint, which follow those of the calls before. It
	 * belongs after the messages it covers.
	 */
	encodeCheckpoint(checkpoint: Checkpoint): Uint8Array {
		const w = new Writer();
		if (!this[_started]) {
			writeStart(w, this[_file]);
		}

		writeCheckpoint(w, checkpoint);
		this[_started] = true;
		return w.buffer.slice(0, w.size);
	}

	/**
	 * The bytes for a presence, which follow those of the calls before. For a
	 * connection, not for a history to keep.
	 */
	encodePresence(presence: StatePresence): Uint8Array {
		const w = new Writer();
		if (!this[_started]) {
			writeStart(w, this[_file]);
		}

		writePresence(w, this[_context], presence);
		this[_started] = true;
		return w.buffer.slice(0, w.size);
	}
}

export interface MessageDecoderOptions {
	/**
	 * Called with each checkpoint in the stream, and how many messages the
	 * decoder had read before it.
	 */
	onCheckpoint?: (checkpoint: Checkpoint, messages: number) => void;

	/**
	 * Called with each presence in the stream, before `decode` returns the
	 * messages around it: `receivePresence()` waits for those it needs.
	 */
	onPresence?: (presence: StatePresence) => void;
}

/**
 * Decodes a stream, in pieces of any size: an item split between pieces is
 * kept until the rest arrives. Use one decoder for each stream. The stream
 * may be from a file, with the signature a file starts with.
 */
export class MessageDecoder {
	declare [_context]: Context;
	declare [_started]: boolean;
	declare [_pending]: Uint8Array;
	declare [_failed]: boolean;
	declare [_count]: number;
	declare [_onCheckpoint]: MessageDecoderOptions["onCheckpoint"];
	declare [_onPresence]: MessageDecoderOptions["onPresence"];

	constructor(options?: MessageDecoderOptions) {
		this[_context] = new Context();
		this[_started] = false;
		this[_pending] = new Uint8Array(0);
		this[_failed] = false;
		this[_count] = 0;
		this[_onCheckpoint] = options?.onCheckpoint;
		this[_onPresence] = options?.onPresence;
	}

	/** How many bytes the decoder holds of an item it has not finished. */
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
		if (!this[_started] && input[0] === SIGNATURE[0]) {
			const length = Math.min(input.length, SIGNATURE.length);
			for (let i = 0; i < length; i++) {
				if (input[i] !== SIGNATURE[i]) {
					this[_failed] = true;
					throw new FormatError("Damaged signature");
				}
			}

			if (input.length <= SIGNATURE.length) {
				// The version is still to come.
				this[_pending] = input.slice();
				return [];
			}

			r.at = SIGNATURE.length;
		}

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
				const item = readItem(r, context);
				if (item && "signature" in item) {
					this[_onCheckpoint]?.(item, this[_count]);
				} else if (item && "seq" in item) {
					this[_onPresence]?.(item);
				} else if (item) {
					messages.push(item);
					this[_count]++;
				}
			} catch (err) {
				if (err !== TRUNCATED) {
					this[_failed] = true;
					throw err;
				}

				// The rest of the item is still to come. Only naming a copy
				// changes the context before an item is read whole.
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
	options?: MessageEncoderOptions,
): Uint8Array {
	return new MessageEncoder(options).encode(messages);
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
