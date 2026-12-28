import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {Edit} from "../src/edit";
import {
	decodeMessages,
	encodeMessages,
	FormatError,
	MessageDecoder,
	MessageEncoder,
} from "../src/format";
import {EditableState} from "../src/state";
import type {StateMessage, StatePresence} from "../src/state";

const test = suite("Format");

let seed = 1;

function random(): number {
	seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
	return seed / 0x7fffffff;
}

function below(n: number): number {
	return Math.floor(random() * n);
}

// Lone surrogates included: any string must survive.
const ALPHABET = ["a", "b", " ", "é", "€", "😀", "\uD83D", "\uDE00", "\n", "中"];

function text(length: number): string {
	return Array.from({length}, () => ALPHABET[below(ALPHABET.length)]).join("");
}

/** A message as plain data, for comparing. */
function plain(message: StateMessage): string {
	return JSON.stringify({
		id: message.id,
		parents: message.parents,
		edit: message.edit,
		revert: message.revert,
		time: message.time,
		author: message.author,
		source: message.source,
	});
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Encodes and decodes the messages, and checks the encoding is canonical. */
function roundTrip(messages: StateMessage[]): Uint8Array {
	const bytes = encodeMessages(messages);
	const back = decodeMessages(bytes);
	Assert.equal(back.map(plain), messages.map(plain));
	Assert.ok(equal(encodeMessages(back), bytes), "not canonical");
	return bytes;
}

/** The messages of three copies editing at once, with undo and redo. */
function session(steps: number): StateMessage[] {
	const sent: StateMessage[] = [];
	const queues: StateMessage[][] = [[], [], []];
	const states = ["a", "b🙂", "c".repeat(20)].map((id, i) => new EditableState({
		id,
		send(message) {
			sent.push(message);
			for (let j = 0; j < 3; j++) {
				if (j !== i) {
					queues[j].push(message);
				}
			}
		},
	}),
	);

	for (let step = 0; step < steps; step++) {
		const k = below(3);
		const state = states[k];
		const value = state.value;
		const r = random();
		if (r < 0.1) {
			state.undo();
		} else if (r < 0.15) {
			state.redo();
		} else if (r < 0.35) {
			for (let n = below(queues[k].length + 1); n > 0; n--) {
				state.receive(queues[k].shift()!);
			}
		} else if (r < 0.45) {
			// Several changes at once.
			let next = value;
			for (let n = 1 + below(3); n > 0; n--) {
				const at = below(next.length + 1);
				next = next.slice(0, at) + text(below(3)) + next.slice(at + below(3));
			}

			state.setValue(next);
		} else if (value.length && random() < 0.2) {
			const at = below(value.length);
			state.applyEdit(new Edit([at, value[at], "", value.length]));
		} else {
			const at = below(value.length + 1);
			state.applyEdit(new Edit([at, "", text(1 + below(2)), value.length]));
		}

		if (random() < 0.1) {
			state.checkpoint();
		}
	}

	return sent;
}

test("sessions round trip, in any order and message by message", () => {
	for (let run = 0; run < 40; run++) {
		const messages = session(120);
		roundTrip(messages);
		// In any order, with duplicates.
		const shuffled = messages
			.concat(messages.slice(0, below(messages.length)))
			.map((message) => [random(), message] as const)
			.sort((a, b) => a[0] - b[0])
			.map(([, message]) => message);
		roundTrip(shuffled);
		for (const message of messages) {
			roundTrip([message]);
		}
	}
});

test("arbitrary messages round trip", () => {
	const sites = ["x", "", "y😀", "\uDC00z", "long-" + "q".repeat(200)];
	const id = (): [number, string] => [
		random() < 0.1 ? Number.MAX_SAFE_INTEGER - 1 - below(5) : 1 + below(50),
		sites[below(sites.length)],
	];
	const authors = [undefined, "ann", "bo😀"];
	for (let run = 0; run < 1000; run++) {
		const messages: StateMessage[] = [];
		for (let n = 1 + below(20); n > 0; n--) {
			const parents = Array.from({length: below(4)}, id);
			const message: StateMessage = {
				// The clock is one more than its parents'.
				id: [
					Math.max(0, ...parents.map(([clock]) => clock)) + 1,
					sites[below(sites.length)],
				],
				parents,
			};
			if (random() < 0.3) {
				message.time = random() < 0.5
					? 1_700_000_000_000 + below(5) * 1000
					: below(1000);
			}

			const author = authors[below(authors.length)];
			if (author !== undefined) {
				message.author = author;
			}

			const source = [undefined, "type", "paste"][below(3)];
			if (source !== undefined) {
				message.source = source;
			}

			if (random() < 0.3) {
				message.revert = Array.from(
					{length: below(5)},
					() =>
						random() < 0.5 && messages.length
							? messages[below(messages.length)].id
							: id(),
				);
			} else {
				const parts: Array<string | number> = [];
				let at = 0;
				for (let t = below(4); t > 0; t--) {
					at += below(5) + (parts.length ? 1 : 0);
					const deleted = text(below(3));
					parts.push(at, deleted, text(below(4)));
					at += deleted.length;
				}

				parts.push(at + below(10));
				message.edit = parts;
			}

			messages.push(message);
		}

		roundTrip(messages);
	}
});

test("typing takes a byte and its text", () => {
	const sent: StateMessage[] = [];
	const state = new EditableState({send: (message) => sent.push(message)});
	for (const char of "hello, world") {
		const length = state.value.length;
		state.applyEdit(new Edit([length, "", char, length]));
	}

	state.applyEdit(new Edit([11, "d", "", 12]));
	const bytes = roundTrip(sent);
	const first = encodeMessages(sent[0]).length;
	// Each keystroke after the first: a header byte and one byte of text.
	Assert.is(bytes.length, first + 2 * (sent.length - 1));
});

test("a decoder takes a stream in pieces of any size", () => {
	const messages = session(200);
	const bytes = encodeMessages(messages);
	for (const size of [1, 2, 3, 7, 64]) {
		const decoder = new MessageDecoder();
		const back: StateMessage[] = [];
		for (let at = 0; at < bytes.length; at += size) {
			back.push(...decoder.decode(bytes.subarray(at, at + size)));
		}

		Assert.is(decoder.buffered, 0);
		Assert.equal(back.map(plain), messages.map(plain));
	}
});

test("an encoder continues its stream across calls", () => {
	const messages = session(100);
	const encoder = new MessageEncoder();
	const decoder = new MessageDecoder();
	const pieces = messages.map((message) => encoder.encode(message));
	const back = pieces.flatMap((piece) => decoder.decode(piece));
	Assert.equal(back.map(plain), messages.map(plain));
	const joined = new Uint8Array(pieces.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const piece of pieces) {
		joined.set(piece, at);
		at += piece.length;
	}

	Assert.ok(equal(joined, encodeMessages(messages)));
});

test("an encoder which throws leaves its stream as it was", () => {
	const encoder = new MessageEncoder();
	const decoder = new MessageDecoder();
	const good: StateMessage = {
		id: [1, "a"],
		parents: [],
		edit: [0, "", "hi", 0],
	};
	const bad: StateMessage = {
		id: [2, "new"],
		parents: [[1, "a"]],
		edit: [5, "", "x", 2],
	};
	decoder.decode(encoder.encode(good));
	Assert.throws(() => encoder.encode([{...good, id: [2, "a"]}, bad]));
	const next: StateMessage = {
		id: [2, "a"],
		parents: [[1, "a"]],
		edit: [2, "", "!", 2],
	};
	Assert.equal(decoder.decode(encoder.encode(next)).map(plain), [plain(next)]);
});

test("damaged bytes throw a FormatError or decode to valid messages", () => {
	const messages: StateMessage[] = [
		{id: [1, "a"], parents: [], edit: [0, "", "hi😀", 0]},
		{id: [2, "a"], parents: [[1, "a"]], edit: [4, "", "!", 4]},
		{id: [3, "b"], parents: [[2, "a"]], revert: [[1, "a"], [2, "a"]]},
	];
	const bytes = encodeMessages(messages);
	for (let run = 0; run < 2000; run++) {
		const damaged = bytes.slice(0, 1 + below(bytes.length));
		for (let n = below(3); n > 0; n--) {
			damaged[1 + below(damaged.length - 1)] = below(256);
		}

		try {
			for (const message of decodeMessages(damaged)) {
				if (message.edit) {
					new Edit(message.edit);
				}
			}
		} catch (err) {
			Assert.instance(err, FormatError);
		}
	}
});

test("a byte order mark is a character like any other", () => {
	const mark = "\uFEFF";
	const messages: StateMessage[] = [
		{
			id: [1, mark + "a"],
			parents: [],
			edit: [0, "", mark + "hi" + mark, 0],
			author: mark,
			source: mark + "type",
		},
		{id: [2, "b"], parents: [[1, mark + "a"]], edit: [0, mark, "", 4]},
	];
	roundTrip(messages);

	// Edits are packed in this format, here and in snapshots.
	const state = new EditableState();
	state.setValue(mark);
	for (let i = 1; i < 3000; i++) {
		state.applyEdit(new Edit([i, "", "x", i]));
	}

	const {value} = new EditableState({id: "b", snapshot: state.snapshot()});
	Assert.is(value, mark + "x".repeat(2999));
});

const isFormatError = (err: unknown) => err instanceof FormatError;

test("a stream must start with the version", () => {
	Assert.throws(() =>
		decodeMessages(new Uint8Array([2, 0x80, 0x61])), isFormatError);
	Assert.throws(() => decodeMessages(new Uint8Array(0)), isFormatError);
	Assert.equal(decodeMessages(new Uint8Array([1])), []);
});

function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

function unhex(text: string): Uint8Array {
	return Uint8Array.from(text.split(" "), (b) => parseInt(b, 16));
}

// Fixed encodings, which change only with a new version of the format.
const VECTORS: Array<[name: string, messages: StateMessage[], bytes: string]> =
	[
		[
			"typing, with an author and times",
			[
				{
					id: [1, "ann"],
					parents: [],
					edit: [0, "", "h", 0],
					time: 1_700_000_000_000,
					author: "u1",
				},
				{
					id: [2, "ann"],
					parents: [[1, "ann"]],
					edit: [1, "", "i", 1],
					time: 1_700_000_000_000,
					author: "u1",
				},
				{
					id: [3, "ann"],
					parents: [[2, "ann"]],
					edit: [1, "i", "", 2],
					time: 1_700_000_001_000,
					author: "u1",
				},
			],
			// AUTHOR ann=u1, TIME, a general edit, a keystroke, TIME +1000, an erase.
			"01 61 08 00 03 61 6e 6e 02 75 31 60 06 80 d0 95 ff bc 31 " +
			"00 01 00 01 00 00 01 68 00 80 69 60 02 a8 0f 40 69",
		],
		[
			"two copies, with several changes, a lone surrogate, and reverts",
			[
				{id: [1, "ann"], parents: [], edit: [0, "", "hello", 0]},
				{
					id: [2, "bo"],
					parents: [[1, "ann"]],
					edit: [0, "h", "H", 4, "", "\uD83D", 5],
				},
				{id: [2, "ann"], parents: [[1, "ann"]], edit: [5, "", "!", 5]},
				{id: [3, "bo"], parents: [[2, "ann"], [2, "bo"]], revert: [[2, "bo"]]},
				{
					id: [4, "ann"],
					parents: [[3, "bo"]],
					revert: [[1, "ann"], [2, "ann"]],
				},
			],
			"01 00 00 03 61 6e 6e 00 01 00 00 05 68 65 6c 6c 6f 00 " +
			"00 00 02 62 6f 01 01 00 00 02 00 01 68 01 48 02 00 03 ed a0 bd 01 " +
			"1c 01 01 00 01 21 " +
			"01 02 02 01 00 00 02 00 00 01 02 00 00 " +
			"01 01 01 02 00 00 01 01 01 01",
		],
	];

test("fixed encodings", () => {
	for (const [name, messages, bytes] of VECTORS) {
		Assert.is(hex(encodeMessages(messages)), bytes, name);
		Assert.equal(
			decodeMessages(unhex(bytes)).map(plain),
			messages.map(plain),
			name,
		);
	}
});

const SIGNATURE = "ed 45 44 49 54 53 0d 0a 00 0a";

function encodeFile(messages: StateMessage[]): Uint8Array {
	const encoder = new MessageEncoder();
	return new Uint8Array([
		...encoder.encodeHeader(),
		...messages.flatMap((message) => [...encoder.encode(message)]),
	]);
}

test("a file is a signature, then the same stream", () => {
	for (const [name, messages, bytes] of VECTORS) {
		const file = encodeFile(messages);
		Assert.is(hex(file), SIGNATURE + " " + bytes, name);
		Assert.equal(decodeMessages(file).map(plain), messages.map(plain), name);
		// It can be read in any pieces.
		for (const size of [1, 3, 10, 11]) {
			const decoder = new MessageDecoder();
			const back: StateMessage[] = [];
			for (let at = 0; at < file.length; at += size) {
				back.push(...decoder.decode(file.subarray(at, at + size)));
			}

			Assert.is(decoder.buffered, 0);
			Assert.equal(back.map(plain), messages.map(plain), name);
		}
	}

	Assert.equal(decodeMessages(encodeFile([])), []);
});

test("a header comes first or not at all", () => {
	const encoder = new MessageEncoder();
	encoder.encode(VECTORS[0][1]);
	Assert.throws(() => encoder.encodeHeader(), /must come first/);
	const twice = new MessageEncoder();
	twice.encodeHeader();
	Assert.throws(() => twice.encodeHeader(), /must come first/);
});

test("a damaged or partial signature is an error", () => {
	const signature = unhex(SIGNATURE);
	for (let i = 1; i <= signature.length; i++) {
		Assert.throws(() => decodeMessages(signature.slice(0, i)), /Truncated/);
	}

	const file = encodeFile(VECTORS[0][1]);
	for (let i = 1; i < signature.length; i++) {
		const damaged = file.slice();
		damaged[i] ^= 0x20;
		Assert.throws(() => decodeMessages(damaged), /Damaged signature/);
	}

	// As converting its line endings either way would leave it.
	for (const [from, to] of [["0d 0a", "0a"], [" 0a", " 0d 0a"]]) {
		const converted = unhex(hex(file).replaceAll(from, to));
		Assert.throws(() => decodeMessages(converted), /Damaged signature/);
	}

	// Once only, and only at the start.
	const twice = new Uint8Array([...signature, ...file]);
	Assert.throws(() => decodeMessages(twice), isFormatError);
});

test("clocks are one more than the parents'", () => {
	Assert.throws(() =>
		encodeMessages({id: [5, "a"], parents: [], edit: [0, "", "x", 0]}));
	Assert.throws(() =>
		encodeMessages({id: [3, "a"], parents: [[1, "b"]], edit: [0]}));
	// The decoder works the clock out, so no stream can say otherwise.
	const [message] = decodeMessages(
		encodeMessages({id: [8, "a"], parents: [[7, "b"], [2, "a"]], edit: [0]}),
	);
	Assert.equal(message.id, [8, "a"]);
});

test("checkpoints pass through a stream between messages", () => {
	const checkpoint = {
		document: "doc",
		count: 1,
		time: 1_700_000_000_000,
		hash: new Uint8Array(32).fill(7),
		key: new Uint8Array(65).fill(4),
		signature: new Uint8Array(64).fill(9),
	};
	const message: StateMessage = {
		id: [1, "a"],
		parents: [],
		edit: [0, "", "x", 0],
		source: "type",
	};
	const encoder = new MessageEncoder();
	const bytes = [
		encoder.encode(message),
		encoder.encodeCheckpoint(checkpoint),
		encoder.encode({...message, id: [2, "a"], parents: [[1, "a"]]}),
	];
	const found: Array<[unknown, number]> = [];
	const decoder = new MessageDecoder({
		onCheckpoint: (checkpoint, before) => found.push([checkpoint, before]),
	});
	const messages = bytes.flatMap((piece) => decoder.decode(piece));
	Assert.is(messages.length, 2);
	Assert.equal(found, [[checkpoint, 1]]);
	// A reader which does not look for checkpoints skips them.
	Assert.is(decodeMessages(encodeMessages(message)).length, 1);
});

test("records of unknown kinds are skipped", () => {
	const bytes = encodeMessages({
		id: [1, "a"],
		parents: [],
		edit: [0, "", "x", 0],
	});
	// A record of kind 31 with three bytes, before the message.
	const extended = new Uint8Array([1, 0x7f, 3, 9, 9, 9, ...bytes.subarray(1)]);
	Assert.equal(
		decodeMessages(extended).map(plain),
		decodeMessages(bytes).map(plain),
	);
	// A known record must be whole.
	Assert.throws(() =>
		decodeMessages(
			new Uint8Array([1, 0x60, 2, 0x80, 0x01, 0x80]),
		), isFormatError);
});

test("a presence passes through a stream and leaves it as it was", () => {
	const messages: StateMessage[] = [
		{id: [1, "a"], parents: [], edit: [0, "", "x", 0]},
		{id: [2, "a"], parents: [[1, "a"]], edit: [1, "", "y", 1]},
		{id: [3, "b"], parents: [[2, "a"]], edit: [0, "x", "", 2]},
	];
	const presences: StatePresence[] = [
		{
			id: "a",
			seq: 1_700_000_000_000,
			parents: [[1, "a"]],
			selection: {start: 1, end: 1, direction: "none"},
		},
		{
			id: "watcher",
			seq: 5,
			parents: [[1, "a"], [7, "unheard of"]],
			selection: {start: 3, end: 300, direction: "backward"},
			author: "",
		},
		{id: "a", seq: 6, parents: [], selection: null, author: "ann"},
	];
	const encoder = new MessageEncoder();
	const alone = new MessageEncoder();
	const found: StatePresence[] = [];
	const decoder = new MessageDecoder({
		onPresence: (presence) => found.push(presence),
	});
	const decoded: StateMessage[] = [];
	for (let i = 0; i < 3; i++) {
		// The messages take the same bytes as with no presence among them.
		const bytes = encoder.encode(messages[i]);
		Assert.equal(bytes, alone.encode(messages[i]));
		// A byte at a time, as the pieces of a stream may be.
		for (const b of [...bytes, ...encoder.encodePresence(presences[i])]) {
			decoded.push(...decoder.decode(new Uint8Array([b])));
		}
	}
	Assert.equal(decoded.map(plain), messages.map(plain));
	Assert.equal(found, presences);
	Assert.throws(() =>
		encoder.encodePresence({...presences[0], seq: -1}));
});

test.run();
