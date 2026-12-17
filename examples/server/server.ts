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
 * The server is a replica like any other. It integrates each client's edits
 * and passes them on to the other clients.
 *
 * It keeps two things. The history is every edit it has had, in the order
 * it got them, kept for good (in DATA, if given). The replica holds the
 * document, and trims its log once every client has caught up, so it stays
 * small. A client can come back after any length of time, with any edits
 * made offline: if it had not seen something the replica has trimmed, the
 * server starts the replica again from the history before taking its edits.
 */
import {appendFileSync, existsSync, readFileSync} from "node:fs";

import type {ServerWebSocket} from "bun";

import {repositorySource} from "../../scripts/repository-source.ts";
import {EditableState} from "../../src/state.ts";
import type {
	ReplicaId,
	ReplicaMessage,
	ReplicaVersion,
} from "../../src/state.ts";
import {covers, includes, PROTOCOL} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";

const START =
	"Edit me in several windows.\nTake one offline, edit both, and bring it back.\n";
const DATA = process.env.DATA;
const GRACE = Number(process.env.GRACE) || 5 * 60 * 1000;

/** Every edit the server has had, in the order it got them. */
const history: ReplicaMessage[] = [];
const inHistory = new Set<string>();
const keyOf = ({id}: ReplicaMessage) => id[0] + "@" + id[1];

function rebuild(): EditableState {
	const replica = new EditableState({id: "server", value: START});
	for (const message of history) {
		replica.receive(message);
	}

	return replica;
}

if (DATA && existsSync(DATA)) {
	for (const line of readFileSync(DATA, "utf8").split("\n")) {
		if (line) {
			const message: ReplicaMessage = JSON.parse(line);
			history.push(message);
			inHistory.add(keyOf(message));
		}
	}
}

let replica = rebuild();

/**
 * The latest version each client has reported, which trimming waits for.
 * A client which disconnects stays here until it has been away for GRACE;
 * after that, trimming stops waiting for it.
 */
const versions = new Map<string, ReplicaVersion>();

/** When each disconnected client left. */
const away = new Map<string, number>();

type Socket = ServerWebSocket<{id?: string}>;
const sockets = new Set<Socket>();

function send(socket: Socket, data: ToClient): void {
	socket.send(JSON.stringify(data));
}

/** How far back each client's undo can still revert, as it last reported. */
const reaches = new Map<string, ReplicaId | undefined>();

function trim(): void {
	replica.trim(Object.fromEntries(versions), Array.from(reaches.values()));
}

setInterval(() => {
	for (const [site, since] of away) {
		if (Date.now() - since > GRACE) {
			away.delete(site);
			versions.delete(site);
			reaches.delete(site);
			replica.forget(site);
		}
	}

	trim();
}, Math.min(GRACE, 10_000));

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
				versions.set(id, replica.version);
				send(socket, {type: "welcome", id, snapshot: replica.snapshot()});
				return;
			}

			// A client which comes back, perhaps after the server forgot it or
			// restarted. Its edits may be concurrent with any edit it had not
			// seen, so the replica needs everything it had not seen.
			const version = data.version ?? {};
			if (!includes(version, replica.trimmed)) {
				replica = rebuild();
				// The new replica has heard from every client in the history,
				// including ones the server had stopped waiting for.
				for (const message of history) {
					const site = message.id[1];
					if (site !== data.id && !versions.has(site)) {
						replica.forget(site);
					}
				}
			}

			socket.data.id = data.id;
			away.delete(data.id);
			versions.set(data.id, version);
			reaches.set(data.id, data.reach);
			send(socket, {
				type: "welcome",
				id: data.id,
				version: replica.version,
				messages: history.filter((message) => !covers(version, message.id)),
			});
			return;
		}

		case "edit": {
			const {message} = data;
			const key = keyOf(message);
			if (inHistory.has(key)) {
				// A client resends edits after reconnecting, in case they were lost.
				return;
			}

			history.push(message);
			inHistory.add(key);
			if (DATA) {
				appendFileSync(DATA, JSON.stringify(message) + "\n");
			}

			replica.receive(message);
			for (const other of sockets) {
				if (other !== socket && other.data.id) {
					send(other, {type: "edit", message});
				}
			}
			return;
		}

		case "version": {
			versions.set(socket.data.id!, data.version);
			reaches.set(socket.data.id!, data.reach);
			trim();
			send(socket, {type: "version", version: replica.version});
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

const server = Bun.serve<{id?: string}>({
	port: Number(process.env.PORT) || 3000,
	fetch(request, server) {
		const {pathname} = new URL(request.url);
		if (pathname === "/socket") {
			return server.upgrade(request, {data: {}})
				? undefined
				: new Response("Expected a WebSocket", {status: 400});
		} else if (pathname === "/client.js") {
			return new Response(client, {
				headers: {"Content-Type": "text/javascript"},
			});
		} else if (pathname === "/state") {
			// For tests: what the server holds.
			return Response.json({
				value: replica.value,
				size: replica.size,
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
			onMessage(socket, JSON.parse(String(data)));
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
