/**
 * A client of the collaboration server: one editor, kept in sync over a
 * WebSocket, with controls to make the network worse.
 *
 * Every edit is kept until the server says it has it, and sent again after a
 * reconnect, so edits made offline or lost in flight are not lost.
 * Duplicates are harmless. A connection which stops answering is treated as
 * lost, and the client reconnects with growing pauses between attempts.
 */
import {createElement} from "@b9g/crank/crank.js";
import type {Context} from "@b9g/crank/crank.js";
import {renderer} from "@b9g/crank/dom.js";
import {Editable, EditableState} from "@b9g/crankeditable";
import type {ReplicaMessage, ReplicaVersion} from "@b9g/revise/replica.js";

import {covers, PROTOCOL} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";

const _generation = Symbol.for("Link._generation");
const _upAt = Symbol.for("Link._upAt");
const _downAt = Symbol.for("Link._downAt");
const _delay = Symbol.for("Link._delay");
const _drop = Symbol.for("Link._drop");

/** How often to tell the server what this client has. */
const REPORT_INTERVAL = 2000;

/** How long without a word from the server before the connection is lost. */
const SILENCE = 3 * REPORT_INTERVAL;

/**
 * A WebSocket behind a simulated network. Each direction stays in order, as
 * it would over TCP, but every message waits for the latency, give or take
 * the jitter. Killing the connection loses whatever is in flight; freezing
 * it loses everything sent either way while the socket stays open, like a
 * network which has gone away without saying so.
 */
class Link {
	latency: number;
	jitter: number;
	frozen: boolean;
	socket: WebSocket | undefined;

	/** In flight in each direction. */
	up: number;
	down: number;
	onOpen: () => void;
	onMessage: (data: ToClient) => void;
	onClose: () => void;
	onChange: () => void;
	declare [_generation]: number;
	declare [_upAt]: number;
	declare [_downAt]: number;

	constructor() {
		this.latency = 0;
		this.jitter = 0;
		this.frozen = false;
		this.socket = undefined;
		this.up = 0;
		this.down = 0;
		this.onOpen = () => {};
		this.onMessage = () => {};
		this.onClose = () => {};
		this.onChange = () => {};
		this[_generation] = 0;
		this[_upAt] = 0;
		this[_downAt] = 0;
	}

	get open(): boolean {
		return this.socket?.readyState === WebSocket.OPEN;
	}

	connect(): void {
		const generation = ++this[_generation];
		const socket = new WebSocket(`ws://${location.host}/socket`);
		this.socket = socket;
		socket.onopen = () => generation === this[_generation] && this.onOpen();
		socket.onmessage = (event) => {
			if (generation !== this[_generation] || this.frozen) {
				return;
			}

			this[_downAt] = this[_delay](this[_downAt]);
			this.down++;
			setTimeout(() => {
				if (generation === this[_generation]) {
					this.down--;
					this.onMessage(JSON.parse(event.data));
				}
			}, this[_downAt] - Date.now());
		};
		socket.onclose = () => {
			if (generation === this[_generation]) {
				this[_drop]();
				this.onClose();
			}
		};
	}

	send(data: ToServer): void {
		const socket = this.socket;
		if (!socket || !this.open || this.frozen) {
			return;
		}

		const generation = this[_generation];
		this[_upAt] = this[_delay](this[_upAt]);
		this.up++;
		this.onChange();
		setTimeout(() => {
			if (generation === this[_generation]) {
				this.up--;
				socket.send(JSON.stringify(data));
				this.onChange();
			}
		}, this[_upAt] - Date.now());
	}

	/** Closes the connection, losing what is in flight. */
	kill(): void {
		const socket = this.socket;
		this[_generation]++;
		this[_drop]();
		socket?.close();
		this.onClose();
	}

	[_delay](at: number): number {
		const delay = this.latency + (Math.random() * 2 - 1) * this.jitter;
		return Math.max(at, Date.now() + Math.max(0, delay));
	}

	[_drop](): void {
		this.socket = undefined;
		this.up = this.down = 0;
		this[_upAt] = this[_downAt] = 0;
	}
}

function *Client(this: Context) {
	let state: EditableState | undefined;
	let site: string | undefined;
	let welcomed = false;
	let wanted = true;
	let refused = "";

	/** Edits sent which the server has not yet said it has. */
	let unconfirmed: ReplicaMessage[] = [];
	let heard = 0;
	let attempts = 0;
	let retryAt = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	const link = new Link();

	const confirm = (version: ReplicaVersion): void => {
		unconfirmed = unconfirmed.filter((message) => !covers(version, message.id));
	};

	link.onMessage = (data) => this.refresh(() => {
		heard = Date.now();
		switch (data.type) {
			case "refused":
				refused = data.reason;
				wanted = false;
				link.kill();
				break;
			case "welcome":
				welcomed = true;
				attempts = 0;
				if ("snapshot" in data) {
					site = data.site;
					state = new EditableState({
						site,
						snapshot: data.snapshot,
						send(message) {
							unconfirmed.push(message);
							if (welcomed) {
								link.send({type: "edit", message});
							}
						},
					});
				} else {
					for (const message of data.messages) {
						state!.receive(message);
					}

					confirm(data.version);
					for (const message of unconfirmed) {
						link.send({type: "edit", message});
					}
				}
				break;
			case "edit":
				state?.receive(data.message);
				break;
			case "version":
				confirm(data.version);
				break;
		}
	});

	const reconnect = (): void => this.refresh(() => {
		clearTimeout(retry);
		if (!wanted) {
			return;
		}

		// Wait longer after each failed attempt, up to 30 seconds, and a
		// random part of that, so clients do not all come back at once.
		const pause =
			attempts &&
			Math.min(30_000, 500 * 2 ** attempts) * (0.5 + Math.random() / 2);
		attempts++;
		retryAt = Date.now() + pause;
		retry = setTimeout(() => link.connect(), pause);
	});

	link.onOpen = () => this.refresh(() => {
		heard = Date.now();
		const replica = state && state.replica;
		link.send({
			type: "hello",
			protocol: PROTOCOL,
			site,
			version: replica && replica.version,
		});
	});
	link.onClose = () => {
		welcomed = false;
		reconnect();
	};
	link.onChange = () => this.refresh();

	link.connect();
	const timer = setInterval(() => this.refresh(() => {
		if (link.open && welcomed && state?.replica) {
			link.send({type: "version", version: state.replica.version});
		}

		// A connection which has gone quiet is gone, whatever the socket says.
		if (
			link.open && Date.now() - heard > SILENCE + 2 * link.latency + link.jitter
		) {
			link.kill();
		}
	}), REPORT_INTERVAL / 4);
	this.cleanup(() => {
		wanted = false;
		clearInterval(timer);
		clearTimeout(retry);
		link.kill();
	});

	for ({} of this) {
		const connected = link.open && welcomed;
		const status = refused
			? refused
			: connected
				? link.frozen ? "Frozen" : "Connected"
				: !wanted
					? "Offline"
					: link.socket
						? "Connecting…"
						: `Reconnecting in ${Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))}s`;
		yield (
			<main data-connected={String(connected)}>
				<header>
					<strong>{site ?? "…"}</strong>
					<button
						onclick={() => this.refresh(() => {
							wanted = !wanted;
							if (wanted) {
								attempts = 0;
								reconnect();
							} else {
								clearTimeout(retry);
								link.kill();
							}
						})}
					>
						{wanted ? "Go offline" : "Go online"}
					</button>
					<button
						disabled={!state?.canUndo()}
						onclick={() => this.refresh(() => {
							state?.undo();
						})}
					>
						Undo
					</button>
					<button
						disabled={!state?.canRedo()}
						onclick={() => this.refresh(() => {
							state?.redo();
						})}
					>
						Redo
					</button>
					<span class="status">
						{status}
						{unconfirmed.length ? ` · ${unconfirmed.length} unconfirmed` : ""}
					</span>
				</header>
				<fieldset class="network">
					<legend>Network</legend>
					<label>
						Latency
						<input
							type="range"
							min="0"
							max="3000"
							step="50"
							value={link.latency}
							aria-label="Latency"
							oninput={(ev: Event) => this.refresh(() => {
								link.latency = Number((ev.target as HTMLInputElement).value);
							})}
						/>
						{link.latency} ms
					</label>
					<label>
						Jitter
						<input
							type="range"
							min="0"
							max="2000"
							step="50"
							value={link.jitter}
							aria-label="Jitter"
							oninput={(ev: Event) => this.refresh(() => {
								link.jitter = Number((ev.target as HTMLInputElement).value);
							})}
						/>
						{link.jitter} ms
					</label>
					<label>
						<input
							type="checkbox"
							checked={link.frozen}
							aria-label="Freeze"
							onchange={(ev: Event) => this.refresh(() => {
								link.frozen = (ev.target as HTMLInputElement).checked;
							})}
						/>
						Freeze
					</label>
					<button disabled={!link.socket} onclick={() => link.kill()}>
						Kill connection
					</button>
					<span class="in-flight">
						↑{link.up} ↓{link.down}
					</span>
				</fieldset>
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
