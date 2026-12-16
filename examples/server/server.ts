/**
 * A collaboration server for one document. Run it with
 *
 *     NODE_PATH=website/node_modules bun examples/server/server.ts
 *
 * and open http://localhost:3000 in several windows.
 *
 * The server is a replica like any other. It integrates each client's edits
 * and passes them on to the other clients. New clients start from a snapshot
 * of its replica; clients which reconnect are sent the edits they missed.
 * Clients report what they have now and then, so the server can trim its log.
 */
import type {ServerWebSocket} from "bun";
import {Replica} from "../../src/replica.ts";
import type {ReplicaMessage, ReplicaVersion} from "../../src/replica.ts";
import {repositorySource} from "../../scripts/repository-source.ts";
import {covers} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";

const replica = new Replica(
	"server",
	"Edit me in several windows.\nTake one offline, edit both, and bring it back.\n",
);

/**
 * Every edit the server has, in the order it got them, to catch up clients
 * which reconnect. An edit goes once every client has it.
 */
let messages: ReplicaMessage[] = [];

/**
 * The latest version each client has reported. A client which disconnects
 * stays here for a while, because it may come back with edits made offline,
 * which could be concurrent with anything it had not seen.
 */
const versions = new Map<string, ReplicaVersion>();

/**
 * How long a client can stay away before the server stops waiting for it.
 * One which comes back later starts again from a snapshot, and loses the
 * edits it made while it was away.
 */
const GRACE = Number(process.env.GRACE) || 5 * 60 * 1000;

/** When each disconnected client left. */
const away = new Map<string, number>();

/** Clients the server has stopped waiting for. */
const forgotten = new Set<string>();

setInterval(() => {
	for (const [site, since] of away) {
		if (Date.now() - since > GRACE) {
			away.delete(site);
			versions.delete(site);
			forgotten.add(site);
			replica.forget(site);
		}
	}

	trim();
}, Math.min(GRACE, 10_000));

type Socket = ServerWebSocket<{site?: string}>;
const sockets = new Set<Socket>();

function send(socket: Socket, data: ToClient): void {
	socket.send(JSON.stringify(data));
}

function trim(): void {
	replica.trim(Object.fromEntries(versions));
	const reports = Array.from(versions.values());
	messages = messages.filter(
		(message) => !reports.every((version) => covers(version, message.id)),
	);
}

function onMessage(socket: Socket, data: ToServer): void {
	switch (data.type) {
		case "hello": {
			if (data.site == null || forgotten.has(data.site)) {
				const site = crypto.randomUUID().slice(0, 8);
				socket.data.site = site;
				// The new client has whatever the snapshot has.
				versions.set(site, replica.version);
				send(socket, {type: "welcome", site, snapshot: replica.snapshot()});
			} else {
				socket.data.site = data.site;
				away.delete(data.site);
				const version = data.version ?? {};
				versions.set(data.site, version);
				send(socket, {
					type: "welcome",
					site: data.site,
					version: replica.version,
					messages: messages.filter((message) => !covers(version, message.id)),
				});
			}
			break;
		}

		case "edit": {
			const {message} = data;
			if (forgotten.has(message.id[1])) {
				// Made before the server forgot its site: it could be concurrent
				// with edits already trimmed.
				break;
			} else if (
				replica.has(message.id) || messages.some((m) => sameId(m, message))
			) {
				// A client resends edits after reconnecting, in case they were lost.
				break;
			}

			replica.receive(message);
			messages.push(message);
			for (const other of sockets) {
				if (other !== socket && other.data.site) {
					send(other, {type: "edit", message});
				}
			}
			break;
		}

		case "version": {
			if (socket.data.site) {
				versions.set(socket.data.site, data.version);
				trim();
			}

			send(socket, {type: "version", version: replica.version});
			break;
		}
	}
}

function sameId(a: ReplicaMessage, b: ReplicaMessage): boolean {
	return a.id[0] === b.id[0] && a.id[1] === b.id[1];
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

const server = Bun.serve<{site?: string}>({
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
				messages: messages.length,
				clients: versions.size,
			});
		}

		return new Response(page);
	},
	websocket: {
		open(socket) {
			sockets.add(socket);
		},
		message(socket, data) {
			onMessage(socket, JSON.parse(String(data)));
		},
		close(socket) {
			sockets.delete(socket);
			if (socket.data.site) {
				away.set(socket.data.site, Date.now());
			}
		},
	},
});

console.log(`Listening on http://localhost:${server.port}`);
