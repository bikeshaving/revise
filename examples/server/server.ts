/**
 * A collaboration server for one document. Run it with
 *
 *     npm run example:server
 *
 * and open http://localhost:3000 in several windows. Set DATA to a file path
 * to keep the document across restarts, PORT to change the port, and GRACE
 * to the number of milliseconds a client may stay away before the server
 * stops waiting for it when trimming.
 *
 * The server is a copy of the document like any other. It takes each
 * client's edits and passes them on to the other clients.
 *
 * It keeps two things. The history is every edit it has had, in the order
 * it got them, kept for good (in DATA, if given, as one stream of the
 * binary format, appended to as edits arrive). The state holds the
 * document, and trims its log once every client has caught up, so it stays
 * small. A client can come back after any length of time, with any edits
 * made offline: if it had not seen something the state has trimmed, the
 * server starts the state again from the history before taking its edits.
 */
import {appendFileSync, existsSync, readFileSync, truncateSync} from "node:fs";

import type {ServerWebSocket} from "bun";

import {repositorySource} from "../../scripts/repository-source.ts";
import {MessageDecoder, MessageEncoder} from "../../src/format.ts";
import {EditableState} from "../../src/state.ts";
import type {EditId, StateMessage, StateVersion} from "../../src/state.ts";
import {covers, includes, PROTOCOL} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";

const START =
	"Edit me in several windows.\nTake one offline, edit both, and bring it back.\n";
const DATA = process.env.DATA;
const GRACE = Number(process.env.GRACE) || 5 * 60 * 1000;

/** Every edit the server has had, in the order it got them. */
const history: StateMessage[] = [];
const inHistory = new Set<string>();
const keyOf = ({id}: StateMessage) => id[0] + "@" + id[1];

function rebuild(): EditableState {
	const state = new EditableState({id: "server", value: START});
	for (const message of history) {
		state.receive(message);
	}

	return state;
}

/** Encodes the history as the data file has it, to append to it. */
const file = new MessageEncoder();
if (DATA && existsSync(DATA)) {
	const bytes = readFileSync(DATA);
	const decoder = new MessageDecoder();
	for (const message of decoder.decode(bytes)) {
		history.push(message);
		inHistory.add(keyOf(message));
	}

	if (decoder.buffered) {
		// The server stopped partway through writing an edit, which its
		// client will send again.
		truncateSync(DATA, bytes.length - decoder.buffered);
	}

	// Brings the encoder to the end of the file, discarding the bytes.
	file.encode(history);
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
}

type Socket = ServerWebSocket<Connection>;
const sockets = new Set<Socket>();

function send(socket: Socket, data: ToClient): void {
	socket.send(JSON.stringify(data));
}

function sendMessages(socket: Socket, messages: StateMessage[]): void {
	if (messages.length) {
		socket.send(socket.data.encoder.encode(messages));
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
	// The history says when the server had each edit, to the second, which
	// the format writes only when it changes.
	const time = Math.floor(Date.now() / 1000) * 1000;
	const fresh: StateMessage[] = [];
	try {
		for (const message of socket.data.decoder.decode(bytes)) {
			const key = keyOf(message);
			// A client resends edits after reconnecting, in case they were lost.
			if (!inHistory.has(key)) {
				const stamped = {...message, time};
				// Throws for a message no copy would make, before it is kept.
				state.receive(stamped);
				history.push(stamped);
				inHistory.add(key);
				fresh.push(stamped);
			}
		}
	} finally {
		// Whatever was kept before a bad message is saved and passed on.
		if (fresh.length) {
			if (DATA) {
				appendFileSync(DATA, file.encode(fresh));
			}

			for (const other of sockets) {
				if (other !== socket && other.data.id) {
					sendMessages(other, fresh);
				}
			}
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
				return;
			}

			// A client which comes back, perhaps after the server forgot it or
			// restarted. Its edits may be concurrent with any edit it had not
			// seen, so the state needs everything it had not seen.
			const version = data.version ?? {};
			if (!includes(version, state.trimmed)) {
				state = rebuild();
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
				data: {encoder: new MessageEncoder(), decoder: new MessageDecoder()},
			})
				? undefined
				: new Response("Expected a WebSocket", {status: 400});
		} else if (pathname === "/client.js") {
			return new Response(client, {
				headers: {"Content-Type": "text/javascript"},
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
			}
		},
	},
});

console.info(
	`Listening on http://localhost:${server.port}` +
		(DATA ? `, keeping the document in ${DATA}` : ""),
);
