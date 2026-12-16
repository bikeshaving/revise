/**
 * A client of the collaboration server: one editor, kept in sync over a
 * WebSocket.
 *
 * Every edit is kept until the server says it has it, and sent again after a
 * reconnect, so edits made offline are not lost. Duplicates are harmless.
 */
import {createElement} from "@b9g/crank/crank.js";
import type {Context} from "@b9g/crank/crank.js";
import {renderer} from "@b9g/crank/dom.js";
import {Editable, EditableState} from "@b9g/crankeditable";
import type {ReplicaMessage} from "@b9g/revise/replica.js";
import {covers} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";

/** How often to tell the server what this client has. */
const REPORT_INTERVAL = 2000;

function *Client(this: Context) {
	let state: EditableState | undefined;
	let site: string | undefined;
	let socket: WebSocket | undefined;
	let online = true;

	/** Edits sent which the server has not yet said it has. */
	let unconfirmed: ReplicaMessage[] = [];
	let notice = "";

	const send = (data: ToServer) => {
		if (socket?.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify(data));
		}
	};

	const confirm = (version: Record<string, number>) => {
		unconfirmed = unconfirmed.filter((message) => !covers(version, message.id));
	};

	const onMessage = (data: ToClient) => {
		switch (data.type) {
			case "welcome": {
				if ("snapshot" in data) {
					if (state && unconfirmed.length) {
						// Away too long: the server had stopped waiting for this client.
						notice = `Away too long to merge: ${unconfirmed.length} offline edits were dropped.`;
					}

					unconfirmed = [];
					site = data.site;
					state = new EditableState({
						site,
						snapshot: data.snapshot,
						send(message) {
							unconfirmed.push(message);
							send({type: "edit", message});
						},
					});
				} else {
					for (const message of data.messages) {
						state!.receive(message);
					}

					confirm(data.version);
					for (const message of unconfirmed) {
						send({type: "edit", message});
					}
				}
				break;
			}

			case "edit":
				state?.receive(data.message);
				break;
			case "version":
				confirm(data.version);
				break;
		}

		this.refresh();
	};

	const connect = () => {
		socket = new WebSocket(`ws://${location.host}/socket`);
		socket.onopen = () => {
			send({type: "hello", site, version: state?.replica?.version});
			this.refresh();
		};
		socket.onmessage = (event) => onMessage(JSON.parse(event.data));
		socket.onclose = () => {
			socket = undefined;
			this.refresh();
			if (online) {
				setTimeout(connect, 1000);
			}
		};
	};

	connect();
	const report = setInterval(() => {
		if (state?.replica) {
			send({type: "version", version: state.replica.version});
		}
	}, REPORT_INTERVAL);
	this.cleanup(() => {
		online = false;
		clearInterval(report);
		socket?.close();
	});

	for ({} of this) {
		const connected = socket?.readyState === WebSocket.OPEN && !!state;
		yield (
			<main data-connected={String(connected)}>
				<header>
					<strong>{site ?? "…"}</strong>
					<button
						onclick={() => {
							online = !online;
							if (online) {
								connect();
							} else {
								socket?.close();
							}
							this.refresh();
						}}
					>
						{online ? "Go offline" : "Go online"}
					</button>
					<button
						disabled={!state?.canUndo()}
						onclick={() => {
							state?.undo();
							this.refresh();
						}}
					>
						Undo
					</button>
					<button
						disabled={!state?.canRedo()}
						onclick={() => {
							state?.redo();
							this.refresh();
						}}
					>
						Redo
					</button>
					<span class="status">
						{connected
							? "Connected"
							: online
								? "Connecting…"
								: `Offline, ${unconfirmed.length} unsent`}
					</span>
				</header>
				{notice && <p class="notice">{notice}</p>}
				{state
					? (
						<Editable state={state} onstatechange={() => this.refresh()}>
							<div class="editable" contenteditable="true" spellcheck={false}>
								{state.value}
							</div>
						</Editable>
					)
					: (
						<p>Connecting…</p>
					)}
			</main>
		);
	}
}

renderer.render(<Client />, document.body);
