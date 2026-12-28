/**
 * Checkpoints: a server's signed word for what a document's history held,
 * and when. A history kept with checkpoints cannot be changed afterwards
 * without breaking them, and the times they give, by the server's clock,
 * show how the document grew, which the times clients give cannot.
 *
 * The messages of a history are chained: each checkpoint hashes the one
 * before it with each message since, encoded alone in the binary format,
 * and the server signs the result with ECDSA on P-256 over SHA-256. See
 * docs/format.md for the exact bytes.
 */
import {decodeMessages, encodeMessages, MessageDecoder} from "./codec.js";
import type {Checkpoint} from "./codec.js";
import type {StateMessage} from "./message.js";

export type {Checkpoint};

const ALGORITHM = {name: "ECDSA", namedCurve: "P-256"};
const SIGNATURE = {name: "ECDSA", hash: "SHA-256"};
const HISTORY = "revise/history/1";
const CHECKPOINT = "revise/checkpoint/1";

const _count = Symbol.for("HistoryChain._count");
const _time = Symbol.for("HistoryChain._time");
const _pending = Symbol.for("HistoryChain._pending");
const _last = Symbol.for("HistoryChain._last");
const _advance = Symbol.for("HistoryChain._advance");

const utf8 = new TextEncoder();

/** The bytes given, one after another. */
function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	let size = 0;
	for (const part of parts) {
		size += part.length;
	}

	const bytes = new Uint8Array(size);
	let at = 0;
	for (const part of parts) {
		bytes.set(part, at);
		at += part.length;
	}

	return bytes;
}

/** A number as four bytes, high first. */
function u32(n: number): Uint8Array {
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, n);
	return bytes;
}

/** A number of up to 2^53 - 1 as eight bytes, high first. */
function u64(n: number): Uint8Array {
	const bytes = new Uint8Array(8);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, Math.floor(n / 2 ** 32));
	view.setUint32(4, n % 2 ** 32);
	return bytes;
}

/** Text, after its length in bytes. */
function text(s: string): Uint8Array {
	const bytes = utf8.encode(s);
	return concat([u32(bytes.length), bytes]);
}

async function sha256(parts: Uint8Array[]): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(parts)));
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** What a checkpoint's signature covers. */
function signed({document, count, time, hash}: Omit<
	Checkpoint,
	"key" | "signature"
>): Uint8Array<ArrayBuffer> {
	return concat([
		utf8.encode(CHECKPOINT),
		text(document),
		u64(count),
		u64(time),
		hash,
	]);
}

/** A new pair of keys for signing checkpoints. */
export async function generateCheckpointKeys(): Promise<CryptoKeyPair> {
	return crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
}

/**
 * Whether a checkpoint's signature is good. Says nothing of whether its key
 * is one to trust, or of whether it matches any history.
 */
export async function verifySignature(
	checkpoint: Checkpoint,
): Promise<boolean> {
	try {
		const key = await crypto.subtle.importKey(
			"raw",
			checkpoint.key.slice(),
			ALGORITHM,
			false,
			["verify"],
		);
		return await crypto.subtle.verify(
			SIGNATURE,
			key,
			checkpoint.signature.slice(),
			signed(checkpoint),
		);
	} catch (err) {
		// A key or signature which is not one at all.
		if (err instanceof DOMException) {
			return false;
		}

		throw err;
	}
}

/**
 * The hashes of a document's history, message by message, from which to
 * make checkpoints or check them. Add the messages in the order the history
 * keeps them.
 */
export class HistoryChain {
	readonly document: string;
	declare [_count]: number;

	/** The time of the last checkpoint. */
	declare [_time]: number;
	declare [_pending]: Uint8Array[];
	declare [_last]: Promise<Uint8Array>;

	/**
	 * Given a checkpoint, the chain carries on from there, without the messages
	 * it covers. It has to be one to trust, such as the keeper's own latest.
	 */
	constructor(document: string, from?: Checkpoint) {
		if (from && from.document !== document) {
			throw new Error(`Checkpoint is for ${from.document}, not ${document}`);
		}

		this.document = document;
		this[_count] = from ? from.count : 0;
		this[_time] = from ? from.time : 0;
		this[_pending] = [];
		this[_last] = from
			? Promise.resolve(from.hash.slice())
			: sha256([utf8.encode(HISTORY), text(document)]);
	}

	/** How many messages the history has. */
	get count(): number {
		return this[_count];
	}

	/** Adds messages to the end of the history. */
	add(messages: StateMessage | Iterable<StateMessage>): void {
		for (const {id, parents, edit, revert, time, author, source} of
			Symbol.iterator in messages
				? messages as Iterable<StateMessage>
				: [messages as StateMessage]) {
			// These fields and no others, whatever later versions add: a reader
			// which skips what it doesn't know has to come to the same hash.
			const bytes = encodeMessages({
				id,
				parents,
				edit,
				revert,
				time,
				author,
				source,
			});
			this[_pending].push(u32(bytes.length), bytes);
			this[_count]++;
		}
	}

	/**
	 * Signs the history as it stands, at the given time by the server's
	 * clock. Messages added while this runs belong to the next checkpoint.
	 *
	 * The times of a history never go back. If the clock has, the checkpoint
	 * has the time of the one before it, until the clock catches up.
	 */
	async checkpoint(time: number, keys: CryptoKeyPair): Promise<Checkpoint> {
		const {document, count} = this;
		time = this[_time] = Math.max(time, this[_time]);
		const hash = await this[_advance]();
		const unsigned = {document, count, time, hash};
		const [key, signature] = await Promise.all([
			crypto.subtle.exportKey("raw", keys.publicKey),
			crypto.subtle.sign(SIGNATURE, keys.privateKey, signed(unsigned)),
		]);
		return {
			...unsigned,
			key: new Uint8Array(key),
			signature: new Uint8Array(signature),
		};
	}

	/**
	 * Throws unless the checkpoint is signed, and covers exactly the history
	 * added so far.
	 */
	async verify(checkpoint: Checkpoint): Promise<void> {
		if (checkpoint.document !== this.document) {
			throw new Error(
				`Checkpoint is for ${checkpoint.document}, not ${this.document}`,
			);
		} else if (checkpoint.count !== this.count) {
			throw new Error(
				`Checkpoint covers ${checkpoint.count} messages, not ${this.count}`,
			);
		} else if (!equal(await this[_advance](), checkpoint.hash)) {
			throw new Error(
				`The history does not match the checkpoint at ${checkpoint.count}`,
			);
		} else if (!(await verifySignature(checkpoint))) {
			throw new Error(`Bad signature at ${checkpoint.count}`);
		}

		this[_time] = Math.max(this[_time], checkpoint.time);
	}

	/** Hashes what has been added since the last call. */
	[_advance](): Promise<Uint8Array> {
		const pending = this[_pending];
		this[_pending] = [];
		this[_last] = this[_last].then((hash) => sha256([hash, ...pending]));
		return this[_last];
	}
}

export interface VerifiedHistory {
	messages: StateMessage[];

	/** The checkpoints, each checked against the messages before it. */
	checkpoints: Checkpoint[];

	/** How many messages, from the start, the checkpoints cover. */
	covered: number;

	/** The chain, to carry on from the end of the history. */
	chain: HistoryChain | undefined;
}

/**
 * Reads a history kept as a stream of the binary format, with checkpoints,
 * and checks every checkpoint against the messages before it. Throws if any
 * does not match, or if the stream is not valid. Which keys to trust is up
 * to the caller: each checkpoint says which key signed it.
 */
export async function verifyHistory(
	bytes: Uint8Array,
): Promise<VerifiedHistory> {
	const found: Array<[checkpoint: Checkpoint, before: number]> = [];
	const decoder = new MessageDecoder({
		onCheckpoint: (checkpoint, before) => found.push([checkpoint, before]),
	});
	const messages = decoder.decode(bytes);
	if (decoder.buffered) {
		// Throws the decoder's error for a stream which stops partway.
		decodeMessages(bytes);
	}

	let chain: HistoryChain | undefined;
	let time = 0;
	for (const [checkpoint, before] of found) {
		chain ??= new HistoryChain(checkpoint.document);
		// A checkpoint comes after what it covers, perhaps well after.
		if (checkpoint.count < chain.count || checkpoint.count > before) {
			throw new Error(
				`Checkpoint covers ${checkpoint.count} messages out of place`,
			);
		} else if (checkpoint.time < time) {
			throw new Error(`Checkpoint at ${checkpoint.count} goes back in time`);
		}

		chain.add(messages.slice(chain.count, checkpoint.count));
		await chain.verify(checkpoint);
		time = checkpoint.time;
	}

	const covered = chain?.count ?? 0;
	chain?.add(messages.slice(covered));
	return {
		messages,
		checkpoints: found.map(([checkpoint]) => checkpoint),
		covered,
		chain,
	};
}
