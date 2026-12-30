/**
 * One document on the server, while anyone has it open: a copy like any
 * other, which passes on what each client sends.
 *
 * Everything which happens to a document goes through its queue, one task at
 * a time, because saving takes time. An edit is taken in, then saved, then
 * passed on and confirmed, so that nobody ever sees an edit, or lets go of
 * one, which the server could still lose. Edits which arrive while others are
 * being saved are saved together next.
 *
 * It holds the document and the recent part of its log, not its history. If
 * anything goes wrong it is read again from what was saved, and the clients
 * send whatever was not confirmed again.
 */
import type {ServerWebSocket} from "bun";

import {encodeMessages, HistoryChain} from "../../src/format.ts";
import type {MessageDecoder, MessageEncoder} from "../../src/format.ts";
import {EditableState, TrimmedError} from "../../src/state.ts";
import type {
	EditId,
	StateMessage,
	StatePresence,
	StateVersion,
} from "../../src/state.ts";
import {covers, includes, PROTOCOL} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";
import type {Store} from "./store.ts";

const START =
	"Edit me in several windows.\nTake one offline, edit both, and bring it back.\n";

/** How many edits to save before replacing the snapshot. */
const SNAPSHOT_INTERVAL = 500;

/**
 * Each connection carries a stream of the binary format each way, which
 * starts afresh with the connection.
 */
export interface Connection {
	document: Document;
	id?: string;
	encoder: MessageEncoder;
	decoder: MessageDecoder;

	/** Presences read from the stream, to take after the edits beside them. */
	presences: StatePresence[];
}

export type Socket = ServerWebSocket<Connection>;

interface Batch {
	socket: Socket;
	messages: StateMessage[];
}

export interface DocumentOptions {
	id: string;
	store: Store;
	keys: CryptoKeyPair;

	/** How long a client may be away before trimming stops waiting for it. */
	grace: number;

	/** Called once the document is no longer in use, or has failed. */
	onClose(): void;
}

function send(socket: Socket, data: ToClient): void {
	socket.send(JSON.stringify(data));
}

export class Document {
	readonly id: string;
	readonly sockets: Set<Socket>;
	closed: boolean;

	/** When it was last in use. */
	used: number;
	readonly options: DocumentOptions;
	state: EditableState;

	/** The hashes of the history, for its checkpoints. */
	chain: HistoryChain;

	/** How many edits the last checkpoint and the last snapshot cover. */
	checkpointed: number;
	snapshotted: number;

	/** Edits which have arrived and are not yet taken in. */
	batches: Batch[];

	/** The latest version each client has reported, which trimming waits for. */
	versions: Map<string, StateVersion>;

	/** How far back each client's undo can still revert, as it last reported. */
	reaches: Map<string, EditId | undefined>;

	/** When each disconnected client left. */
	away: Map<string, number>;

	/** Settles when every task so far is done. */
	tail: Promise<void>;

	constructor(options: DocumentOptions) {
		this.id = options.id;
		this.options = options;
		this.sockets = new Set();
		this.closed = false;
		this.used = Date.now();
		this.state = new EditableState({id: "server"});
		this.chain = new HistoryChain(this.id);
		this.checkpointed = 0;
		this.snapshotted = 0;
		this.batches = [];
		this.versions = new Map();
		this.reaches = new Map();
		this.away = new Map();
		this.tail = Promise.resolve();
		this.run(() => this.load());
	}

	/** Runs a task once those before it are done. */
	run(task: () => void | Promise<void>): Promise<void> {
		this.tail = this.tail.then(async () => {
			if (!this.closed) {
				await task();
			}
		}).catch((err) => {
			// The clients connect again, to a document read afresh.
			console.error(err);
			this.close();
		});
		return this.tail;
	}

	close(): void {
		this.closed = true;
		for (const socket of this.sockets) {
			socket.close(1011, "The document failed");
		}

		this.options.onClose();
	}

	/** Reads the document from what was saved, from the start if `whole`. */
	async load(whole = false): Promise<void> {
		const {store} = this.options;
		const last = this.state;
		const saved = whole ? undefined : await store.loadSnapshot(this.id);
		const checkpoint = await store.lastCheckpoint(this.id);
		const chain = new HistoryChain(this.id, checkpoint);
		const state = new EditableState({id: "server", snapshot: saved?.snapshot});
		const covered = Math.min(saved?.count ?? 0, chain.count);
		for await (const edits of store.editsAfter(this.id, covered)) {
			for (const {position, message} of edits) {
				if (position > (saved?.count ?? 0)) {
					state.receive(message);
				}

				if (position > chain.count) {
					chain.add(message);
				}
			}
		}

		if (!chain.count) {
			// A new document. The text to begin with is an edit too, so that the
			// history has it all.
			const messages: StateMessage[] = [];
			new EditableState({
				id: "server",
				now: Date.now,
				send: (message) => messages.push(message),
			}).setValue(START, "start");
			await store.addEdits(this.id, 1, messages);
			for (const message of messages) {
				state.receive(message);
				chain.add(message);
			}
		}

		// Nobody waits for those who are not here. One who comes back without
		// something which has been trimmed makes the server read it all again.
		for (const site of Object.keys(state.version)) {
			if (!this.versions.has(site)) {
				state.forget(site);
			}
		}

		for (const {id} of last.peers) {
			state.receivePresence(last.presence(id)!);
		}

		this.state = state;
		this.chain = chain;
		this.checkpointed = checkpoint?.count ?? 0;
		this.snapshotted = saved?.count ?? 0;
	}

	/** Takes a frame of a client's stream. */
	receive(socket: Socket, bytes: Uint8Array): void {
		const messages = socket.data.decoder.decode(bytes);
		const presences = socket.data.presences.splice(0);
		if (messages.length) {
			this.batches.push({socket, messages});
			this.run(() => this.save());
		}

		if (presences.length) {
			this.run(() => {
				for (const presence of presences) {
					// A client speaks only for itself.
					if (presence.id === socket.data.id && this.sockets.has(socket)) {
						this.state.receivePresence(presence);
						this.sendPresence(presence);
					}
				}
			});
		}
	}

	/** Saves the edits which have arrived, and then passes them on. */
	async save(): Promise<void> {
		const batches = this.batches.splice(0);
		const fresh: Batch[] = [];
		for (let i = 0; i < batches.length; i++) {
			try {
				fresh.push(this.takeIn(batches[i]));
			} catch (err) {
				if (err instanceof TrimmedError) {
					// It was made before some edit which the server has trimmed since,
					// such as while its author was away. The history has them all.
					await this.load(true);
					fresh.length = 0;
					i = -1;
					continue;
				}

				// No copy would send this. The state may be partway through it, so
				// it goes, and the others' edits are taken in again without it.
				console.error(err);
				batches[i].socket.close(1007, "Bad edits");
				batches.splice(i, 1);
				await this.load();
				fresh.length = 0;
				i = -1;
			}
		}

		const messages = fresh.flatMap((batch) => batch.messages);
		if (!messages.length) {
			return;
		}

		// If this fails, so does the document: see run().
		await this.options.store.addEdits(this.id, this.chain.count + 1, messages);
		this.chain.add(messages);
		for (const {socket, messages} of fresh) {
			for (const other of this.sockets) {
				if (other !== socket && other.data.id && messages.length) {
					other.send(other.data.encoder.encode(messages));
				}
			}
		}

		if (this.chain.count - this.snapshotted >= SNAPSHOT_INTERVAL) {
			await this.saveSnapshot();
		}
	}

	/** Takes edits into the state, and returns those it did not have. */
	takeIn({socket, messages}: Batch): Batch {
		const fresh: StateMessage[] = [];
		for (const message of messages) {
			// A client resends edits after reconnecting, in case they were lost.
			if (covers(this.state.version, message.id)) {
				continue;
			} else if (message.id[1] !== socket.data.id) {
				throw new Error(`${socket.data.id} sent an edit by ${message.id[1]}`);
			}

			const {version} = this.state;
			if (!message.parents.every((parent) => covers(version, parent))) {
				// The server had everything the client did when it connected, so
				// it cannot be waiting for anything.
				throw new Error("An edit came before one it follows");
			}

			this.state.receive(message);
			fresh.push(message);
			// Its author can undo it, though the last report was too early to say.
			if (!this.reaches.get(message.id[1])) {
				this.reaches.set(message.id[1], message.id);
			}
		}

		// Throws now, if at all, before any of it is saved.
		encodeMessages(fresh);
		return {socket, messages: fresh};
	}

	async saveSnapshot(): Promise<void> {
		this.trim();
		const {count} = this.chain;
		if (count > this.snapshotted) {
			await this.options.store.saveSnapshot(
				this.id,
				count,
				this.state.snapshot(),
			);
			this.snapshotted = count;
		}
	}

	/** Signs the history so far, if there is more of it than last time. */
	async checkpoint(): Promise<void> {
		if (this.chain.count > this.checkpointed) {
			const {keys, store} = this.options;
			const checkpoint = await this.chain.checkpoint(Date.now(), keys);
			await store.addCheckpoint(checkpoint);
			this.checkpointed = checkpoint.count;
		}
	}

	trim(): void {
		for (const [site, since] of this.away) {
			if (Date.now() - since > this.options.grace) {
				this.away.delete(site);
				this.versions.delete(site);
				this.reaches.delete(site);
				this.state.forget(site);
			}
		}

		this.state.trim(
			Object.fromEntries(this.versions),
			Array.from(this.reaches.values()),
		);
	}

	/** Lets go of the document if nobody has it open, once it is all saved. */
	unload(): Promise<void> {
		return this.run(async () => {
			if (!this.sockets.size) {
				await this.checkpoint();
				await this.saveSnapshot();
				// Someone may have come meanwhile.
				if (!this.sockets.size) {
					this.close();
				}
			}
		});
	}

	open(socket: Socket): void {
		this.sockets.add(socket);
	}

	leave(socket: Socket): void {
		this.sockets.delete(socket);
		this.used = Date.now();
		this.run(() => {
			const {id} = socket.data;
			if (
				id == null || Array.from(this.sockets).some((s) => s.data.id === id)
			) {
				// It has connected again already.
				return;
			}

			this.away.set(id, Date.now());
			const left = this.state.removePeer(id);
			if (left) {
				this.sendPresence(left);
			}
		});
	}

	/** Tells every other client where a client's selection is. */
	sendPresence(presence: StatePresence): void {
		for (const socket of this.sockets) {
			if (socket.data.id && socket.data.id !== presence.id) {
				socket.send(socket.data.encoder.encodePresence(presence));
			}
		}
	}

	/** Tells a client which has just connected where the others are. */
	sendPresences(socket: Socket): void {
		for (const {id} of this.state.peers) {
			if (id !== socket.data.id) {
				socket.send(
					socket.data.encoder.encodePresence(this.state.presence(id)!),
				);
			}
		}
	}

	onMessage(socket: Socket, data: ToServer): void {
		this.run(async () => {
			if (!this.sockets.has(socket)) {
				return;
			} else if (data.type === "hello") {
				await this.hello(socket, data);
			} else if (socket.data.id != null) {
				// Nothing counts before the handshake.
				this.versions.set(socket.data.id, data.version);
				this.reaches.set(socket.data.id, data.reach);
				this.trim();
				// This comes after everything it covers has been saved.
				send(socket, {type: "version", version: this.state.version});
			}
		});
	}

	async hello(socket: Socket, data: ToServer & {type: "hello"}): Promise<void> {
		if (data.protocol !== PROTOCOL) {
			send(socket, {
				type: "refused",
				reason: `The server speaks protocol ${PROTOCOL}, not ${data.protocol}. Reload the page.`,
			});
			socket.close();
			return;
		}

		if (data.id == null) {
			const id = crypto.randomUUID().slice(0, 8);
			socket.data.id = id;
			// The new client has whatever the snapshot has.
			this.versions.set(id, this.state.version);
			send(socket, {type: "welcome", id, snapshot: this.state.snapshot()});
			this.sendPresences(socket);
			return;
		}

		// A client which comes back, perhaps after the server forgot it or
		// restarted. Its edits may be concurrent with any edit it had not
		// seen, so the state needs everything it had not seen.
		const version = data.version ?? {};
		this.away.delete(data.id);
		this.versions.set(data.id, version);
		this.reaches.set(data.id, data.reach);
		if (data.whole || !includes(version, this.state.trimmed)) {
			await this.load(true);
		}

		if (data.whole) {
			socket.data.id = data.id;
			this.versions.set(data.id, this.state.version);
			send(socket, {
				type: "welcome",
				id: data.id,
				snapshot: this.state.snapshot(),
			});
			this.sendPresences(socket);
			return;
		}

		const {store} = this.options;
		const missed = await store.editsSince(this.id, version, this.state.version);
		socket.data.id = data.id;
		send(socket, {type: "welcome", id: data.id, version: this.state.version});
		if (missed.length) {
			socket.send(socket.data.encoder.encode(missed));
		}

		this.sendPresences(socket);
	}
}
