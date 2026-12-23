/**
 * A collaboration server for one document. Run it with
 *
 *     npm run example:server
 *
 * and open http://localhost:3000 in several windows. Set DATA to a file path
 * to keep the document across restarts, PORT to change the port, GRACE to
 * the number of milliseconds a client may stay away before the server stops
 * waiting for it when trimming, and CHECKPOINT to how often, in
 * milliseconds, to sign the history.
 *
 * The server is a copy of the document like any other. It takes each
 * client's edits and passes them on to the other clients.
 *
 * It passes on where each client's selection is too, and tells the others when
 * a client has left, but does not keep it.
 *
 * It keeps two things. The history is every edit it has had, in the order
 * it got them, kept for good (in DATA, if given, as one stream of the
 * binary format, appended to as edits arrive). The state holds the
 * document, and trims its log once every client has caught up, so it stays
 * small. A client can come back after any length of time, with any edits
 * made offline: if it had not seen something the state has trimmed, the
 * server starts the state again from the history before taking its edits.
 *
 * The history is evidence of how the document was written: each edit, with
 * when its author made it and how (typed, pasted and so on), as the clients
 * say. Every so often the server signs a checkpoint of the history so far
 * into it, with the time by its own clock, so that the history cannot be
 * changed afterwards, and shows when the server had each part. GET /history
 * downloads it, and /key gives the key which signs it; check a history with
 * `bun examples/server/verify.ts`. The key is kept beside DATA, in DATA.key.
 */
import {
	appendFileSync,
	existsSync,
	readFileSync,
	truncateSync,
	writeFileSync,
} from "node:fs";

import type {ServerWebSocket} from "bun";

import {repositorySource} from "../../scripts/repository-source.ts";
import {
	generateCheckpointKeys,
	HistoryChain,
	MessageDecoder,
	MessageEncoder,
	verifyHistory,
} from "../../src/format.ts";
import {EditableState} from "../../src/state.ts";
import type {
	EditId,
	StateMessage,
	StatePresence,
	StateVersion,
} from "../../src/state.ts";
import {covers, includes, PROTOCOL} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";

const START =
	"Edit me in several windows.\nTake one offline, edit both, and bring it back.\n";
const DATA = process.env.DATA;
const GRACE = Number(process.env.GRACE) || 5 * 60 * 1000;
const CHECKPOINT = Number(process.env.CHECKPOINT) || 30_000;

/** Every edit the server has had, in the order it got them. */
const history: StateMessage[] = [];
const inHistory = new Set<string>();
const keyOf = ({id}: StateMessage) => id[0] + "@" + id[1];

function rebuild(): EditableState {
	const state = new EditableState({id: "server"});
	for (const message of history) {
		state.receive(message);
	}

	return state;
}

/** Encodes the history as the data file has it, to append to it. */
const file = new MessageEncoder();

/** The history as the data file has it, kept in memory too, to serve. */
const stored: Uint8Array[] = [];

function store(bytes: Uint8Array): void {
	stored.push(bytes);
	if (DATA) {
		appendFileSync(DATA, bytes);
	}
}

/** The hashes of the history in DATA, to carry on from. */
let loaded: HistoryChain | undefined;

/** How many messages the last checkpoint covers. */
let checkpointed = 0;
if (DATA && existsSync(DATA)) {
	let bytes: Uint8Array = readFileSync(DATA);
	const decoder = new MessageDecoder();
	decoder.decode(bytes);
	if (decoder.buffered) {
		// The server stopped partway through writing an edit, which its
		// client will send again.
		bytes = bytes.subarray(0, bytes.length - decoder.buffered);
		truncateSync(DATA, bytes.length);
	}

	// Throws if the history no longer matches its checkpoints.
	const verified = await verifyHistory(bytes);
	for (const message of verified.messages) {
		history.push(message);
		inHistory.add(keyOf(message));
	}

	stored.push(bytes);
	loaded = verified.chain;
	checkpointed = verified.covered;
	// Brings the encoder to the end of the file, discarding the bytes.
	file.encode(history);
}

/** The keys which sign checkpoints, and the document's id, which they name. */
const KEY = DATA && DATA + ".key";
const ALGORITHM = {name: "ECDSA", namedCurve: "P-256"};
let keys: CryptoKeyPair;
let document: string;
if (KEY && existsSync(KEY)) {
	const saved = JSON.parse(readFileSync(KEY, "utf8"));
	document = saved.document;
	keys = {
		privateKey: await crypto.subtle.importKey(
			"jwk",
			saved.privateKey,
			ALGORITHM,
			true,
			["sign"],
		),
		publicKey: await crypto.subtle.importKey(
			"jwk",
			saved.publicKey,
			ALGORITHM,
			true,
			["verify"],
		),
	};
} else {
	keys = await generateCheckpointKeys();
	document = loaded?.document ?? crypto.randomUUID();
	if (KEY) {
		writeFileSync(
			KEY,
			JSON.stringify({
				document,
				privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey),
				publicKey: await crypto.subtle.exportKey("jwk", keys.publicKey),
			}),
		);
	}
}

if (loaded && loaded.document !== document) {
	throw new Error(
		`${DATA} is the history of ${loaded.document}, not ${document}`,
	);
}

/** The hashes of the history, for its checkpoints. */
const chain = loaded ?? new HistoryChain(document);
if (!loaded) {
	chain.add(history);
}

const publicKey = new Uint8Array(
	await crypto.subtle.exportKey("raw", keys.publicKey),
);

let signing = false;
setInterval(async () => {
	if (signing || chain.count === checkpointed) {
		return;
	}

	signing = true;
	try {
		// Edits which arrive meanwhile are stored before the checkpoint, which
		// covers only those before it began.
		const checkpoint = await chain.checkpoint(Date.now(), keys);
		store(file.encodeCheckpoint(checkpoint));
		checkpointed = checkpoint.count;
	} finally {
		signing = false;
	}
}, CHECKPOINT);

if (!history.length) {
	// The text to begin with is an edit too, so that the history has it all.
	new EditableState({
		id: "server",
		now: Date.now,
		send(message) {
			history.push(message);
			inHistory.add(keyOf(message));
			store(file.encode(message));
			chain.add(message);
		},
	}).setValue(START, "start");
}

let state = rebuild();

/**
 * The latest version each client has reported, which trimming waits for.
 * A client which disconnects stays here until it has been away for GRACE;
 * after that, trimming stops waiting for it.
 */
const versions = new Map<string, StateVersion>();

/** When each disconnected client left. */
const away = new Map<string, number>();

/**
 * Each connection carries a stream of the binary format each way, which
 * starts afresh with the connection.
 */
interface Connection {
	id?: string;
	encoder: MessageEncoder;
	decoder: MessageDecoder;

	/** Presences to pass on, once the edits which came with them have been. */
	presences: StatePresence[];
}

type Socket = ServerWebSocket<Connection>;
const sockets = new Set<Socket>();

function send(socket: Socket, data: ToClient): void {
	socket.send(JSON.stringify(data));
}

/** Tells every other client where a client's selection is. */
function sendPresence(presence: StatePresence): void {
	for (const socket of sockets) {
		if (socket.data.id && socket.data.id !== presence.id) {
			socket.send(socket.data.encoder.encodePresence(presence));
		}
	}
}

/** Takes the presence of a client, which speaks only for itself. */
function onPresence(socket: Socket, presence: StatePresence): void {
	if (presence.id === socket.data.id) {
		state.receivePresence(presence);
		socket.data.presences.push(presence);
	}
}

function sendMessages(socket: Socket, messages: StateMessage[]): void {
	if (messages.length) {
		socket.send(socket.data.encoder.encode(messages));
	}
}

/** Tells a client which has just connected where the others are. */
function sendPresences(socket: Socket): void {
	for (const {id} of state.peers) {
		if (id !== socket.data.id) {
			socket.send(socket.data.encoder.encodePresence(state.presence(id)!));
		}
	}
}

/** How far back each client's undo can still revert, as it last reported. */
const reaches = new Map<string, EditId | undefined>();

function trim(): void {
	state.trim(Object.fromEntries(versions), Array.from(reaches.values()));
}

setInterval(() => {
	for (const [site, since] of away) {
		if (Date.now() - since > GRACE) {
			away.delete(site);
			versions.delete(site);
			reaches.delete(site);
			state.forget(site);
		}
	}

	trim();
}, Math.min(GRACE, 10_000));

function onEdits(socket: Socket, bytes: Uint8Array): void {
	const fresh: StateMessage[] = [];
	try {
		for (const message of socket.data.decoder.decode(bytes)) {
			const key = keyOf(message);
			// A client resends edits after reconnecting, in case they were lost.
			if (!inHistory.has(key)) {
				// Throws for a message no copy would make, before it is kept.
				state.receive(message);
				history.push(message);
				inHistory.add(key);
				fresh.push(message);
			}
		}
	} finally {
		// Whatever was kept before a bad message is saved and passed on.
		if (fresh.length) {
			store(file.encode(fresh));
			chain.add(fresh);

			for (const other of sockets) {
				if (other !== socket && other.data.id) {
					sendMessages(other, fresh);
				}
			}
		}

		for (const presence of socket.data.presences.splice(0)) {
			sendPresence(presence);
		}
	}
}

function onMessage(socket: Socket, data: ToServer): void {
	if (data.type !== "hello" && socket.data.id == null) {
		// Nothing counts before the handshake.
		return;
	}

	switch (data.type) {
		case "hello": {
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
				versions.set(id, state.version);
				send(socket, {type: "welcome", id, snapshot: state.snapshot()});
				sendPresences(socket);
				return;
			}

			// A client which comes back, perhaps after the server forgot it or
			// restarted. Its edits may be concurrent with any edit it had not
			// seen, so the state needs everything it had not seen.
			const version = data.version ?? {};
			if (!includes(version, state.trimmed)) {
				const last = state;
				state = rebuild();
				for (const {id} of last.peers) {
					state.receivePresence(last.presence(id)!);
				}
				// The new state has heard from every client in the history,
				// including ones the server had stopped waiting for.
				for (const message of history) {
					const site = message.id[1];
					if (site !== data.id && !versions.has(site)) {
						state.forget(site);
					}
				}
			}

			socket.data.id = data.id;
			away.delete(data.id);
			versions.set(data.id, version);
			reaches.set(data.id, data.reach);
			send(socket, {type: "welcome", id: data.id, version: state.version});
			sendMessages(
				socket,
				history.filter((message) => !covers(version, message.id)),
			);
			sendPresences(socket);
			return;
		}

		case "version": {
			versions.set(socket.data.id!, data.version);
			reaches.set(socket.data.id!, data.reach);
			trim();
			send(socket, {type: "version", version: state.version});
			return;
		}
	}
}

const build = await Bun.build({
	entrypoints: [new URL("./client.tsx", import.meta.url).pathname],
	target: "browser",
	plugins: [repositorySource],
});
if (!build.success) {
	for (const log of build.logs) {
		console.error(log);
	}

	process.exit(1);
}

const client = await build.outputs[0].text();
const page = Bun.file(new URL("./index.html", import.meta.url).pathname);

const server = Bun.serve<Connection>({
	port: Number(process.env.PORT) || 3000,
	fetch(request, server) {
		const {pathname} = new URL(request.url);
		if (pathname === "/socket") {
			return server.upgrade(request, {
				data: {
					encoder: new MessageEncoder(),
					decoder: new MessageDecoder(),
					presences: [],
				},
			})
				? undefined
				: new Response("Expected a WebSocket", {status: 400});
		} else if (pathname === "/client.js") {
			return new Response(client, {
				headers: {"Content-Type": "text/javascript"},
			});
		} else if (pathname === "/history") {
			return new Response(new Blob(stored as BlobPart[]), {
				headers: {
					"Content-Type": "application/octet-stream",
					"Content-Disposition": 'attachment; filename="history.revise"',
				},
			});
		} else if (pathname === "/key") {
			return Response.json({
				document,
				key: Buffer.from(publicKey).toString("hex"),
			});
		} else if (pathname === "/state") {
			// For tests: what the server holds.
			return Response.json({
				value: state.value,
				size: state.size,
				history: history.length,
				clients: versions.size,
			});
		}

		return new Response(page);
	},
	websocket: {
		// The server pings each socket, and closes one which stops answering,
		// such as a laptop which went to sleep.
		idleTimeout: 30,
		sendPings: true,
		open(socket) {
			sockets.add(socket);
			socket.data.decoder = new MessageDecoder({
				onPresence: (presence) => onPresence(socket, presence),
			});
		},
		message(socket, data) {
			if (typeof data === "string") {
				onMessage(socket, JSON.parse(data));
			} else if (socket.data.id != null) {
				// Edits, which count only after the handshake.
				try {
					onEdits(socket, data);
				} catch (err) {
					// The stream is broken. The client reconnects with a new one
					// and sends its edits again.
					console.error(err);
					socket.close(1007, "Bad edits");
				}
			}
		},
		close(socket) {
			sockets.delete(socket);
			if (socket.data.id) {
				away.set(socket.data.id, Date.now());
				const presence = state.presence(socket.data.id);
				if (presence) {
					// It has left: the same presence, with no selection.
					const left = {...presence, selection: null};
					state.receivePresence(left);
					sendPresence(left);
				}
			}
		},
	},
});

console.info(
	`Listening on http://localhost:${server.port}` +
		(DATA ? `, keeping the document in ${DATA}` : ""),
);
