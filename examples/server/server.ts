/**
 * A collaboration server. Run it with
 *
 *     npm run example:server
 *
 * and open http://localhost:3000 in several windows. Each document has a page
 * of its own, at /d/<name>/, and is made when someone first opens it.
 *
 * - DATA is the SQLite database which keeps the documents: documents.db
 *   beside this file, if not given.
 * - HOST is the address to listen on: this machine alone, if not given. There
 *   is no sign-in, so with 0.0.0.0 anyone on the network can read and edit.
 * - PORT is the port.
 * - GRACE is how long a client may stay away, in milliseconds, before the
 *   server stops waiting for it when trimming.
 * - CHECKPOINT is how often to sign the histories, in milliseconds.
 * - IDLE is how long to hold a document which nobody has open, in
 *   milliseconds.
 *
 * The server is a copy of each document like any other: it takes each
 * client's edits, saves them, and passes them on to the others. It passes on
 * where each client's selection is too, and tells the others when a client
 * has left, but does not keep that. See document.ts for how it does it, and
 * store.ts for what it keeps.
 *
 * It keeps every edit for good. A client can come back after any length of
 * time, with any edits made offline. The history is also evidence of how a
 * document was written: each edit, with when its author made it and how
 * (typed, pasted and so on), as the clients say. Every so often the server
 * signs a checkpoint of the history so far, with the time by its own clock,
 * so that the history cannot be changed afterwards, and shows when the server
 * had each part. A document's page has its history at history, and the key
 * which signs it at key; check one with `bun examples/server/verify.ts`.
 */
import {repositorySource} from "../../scripts/repository-source.ts";
import {MessageDecoder, MessageEncoder} from "../../src/format.ts";
import {Document} from "./document.ts";
import type {Connection} from "./document.ts";
import {readToServer} from "./protocol.ts";
import type {ToServer} from "./protocol.ts";
import {Store} from "./store.ts";

const DATA =
	process.env.DATA ?? new URL("./documents.db", import.meta.url).pathname;
const GRACE = Number(process.env.GRACE) || 5 * 60 * 1000;
const CHECKPOINT = Number(process.env.CHECKPOINT) || 30_000;
const IDLE = Number(process.env.IDLE) || 60_000;

const store = await Store.open(DATA);
const keys = await store.keys();
const publicKey = new Uint8Array(
	await crypto.subtle.exportKey("raw", keys.publicKey),
);

/** The documents in use. */
const documents = new Map<string, Document>();

function documentOf(id: string): Document {
	let document = documents.get(id);
	if (!document) {
		document = new Document({
			id,
			store,
			keys,
			grace: GRACE,
			onClose: () => documents.delete(id),
		});
		documents.set(id, document);
	}

	return document;
}

setInterval(() => {
	for (const document of documents.values()) {
		document.run(() => document.checkpoint());
	}
}, CHECKPOINT);

setInterval(() => {
	for (const document of documents.values()) {
		if (!document.sockets.size && Date.now() - document.used > IDLE) {
			document.unload();
		} else {
			document.run(() => document.trim());
		}
	}
}, Math.min(GRACE, IDLE, 10_000));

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
	// Anyone who can connect can read and edit, as there is no sign-in.
	hostname: process.env.HOST || "127.0.0.1",
	port: Number(process.env.PORT) || 3000,
	async fetch(request, server) {
		const {pathname} = new URL(request.url);
		if (pathname === "/" || pathname === "/new") {
			const id = pathname === "/" ? "demo" : crypto.randomUUID().slice(0, 8);
			return Response.redirect(`/d/${id}/`, 302);
		}

		const match = /^\/d\/([\w-]{1,64})\/([\w.]*)$/.exec(pathname);
		if (!match) {
			return new Response("Not found", {status: 404});
		}

		const [, id, file] = match;
		switch (file) {
			case "":
				return new Response(page);
			case "client.js":
				return new Response(client, {
					headers: {"Content-Type": "text/javascript"},
				});
			case "socket": {
				const presences: Connection["presences"] = [];
				return server.upgrade(request, {
					data: {
						document: documentOf(id),
						encoder: new MessageEncoder(),
						decoder: new MessageDecoder({
							onPresence: (presence) => presences.push(presence),
						}),
						presences,
					},
				})
					? undefined
					: new Response("Expected a WebSocket", {status: 400});
			}

			case "history":
				return new Response(store.history(id), {
					headers: {
						"Content-Type": "application/octet-stream",
						"Content-Disposition": `attachment; filename="${id}.edits"`,
					},
				});
			case "key":
				return Response.json({
					document: id,
					key: Buffer.from(publicKey).toString("hex"),
				});
			case "state": {
				// For tests: what the server holds.
				const document = documentOf(id);
				await document.run(() => {});
				return Response.json({
					value: document.state.value,
					size: document.state.size,
					history: document.chain.count,
					clients: document.versions.size,
				});
			}
		}

		return new Response("Not found", {status: 404});
	},
	websocket: {
		// The server pings each socket, and closes one which stops answering,
		// such as a laptop which went to sleep.
		idleTimeout: 30,
		sendPings: true,
		open(socket) {
			// It may have been let go of since the request.
			socket.data.document = documentOf(socket.data.document.id);
			socket.data.document.open(socket);
		},
		message(socket, data) {
			const {document} = socket.data;
			if (typeof data === "string") {
				let message: ToServer;
				try {
					message = readToServer(data);
				} catch (err) {
					// Only the client which sent it goes.
					console.error(err);
					socket.close(1007, "Bad message");
					return;
				}

				document.onMessage(socket, message);
			} else if (socket.data.id != null) {
				// Edits, which count only after the handshake.
				try {
					document.receive(socket, data);
				} catch (err) {
					// The stream is broken. The client reconnects with a new one
					// and sends its edits again.
					console.error(err);
					socket.close(1007, "Bad edits");
				}
			}
		},
		close(socket) {
			socket.data.document.leave(socket);
		},
	},
});

console.info(
	`Listening on http://localhost:${server.port}, keeping documents in ${DATA}`,
);
