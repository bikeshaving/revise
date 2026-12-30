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
import {Editable} from "@b9g/crankeditable";
import type {ContentAreaElement} from "@b9g/revise/contentarea.js";
import {
	decodeMessages,
	MessageDecoder,
	MessageEncoder,
} from "@b9g/revise/format.js";
import {EditableState, TrimmedError} from "@b9g/revise/state.js";
import type {EditId, StateMessage, StateVersion} from "@b9g/revise/state.js";

import {keyOf} from "./changes.ts";
import {covers, PROTOCOL} from "./protocol.ts";
import type {ToClient, ToServer} from "./protocol.ts";
import {colorOf, ReviewPane} from "./review.tsx";

const _generation = Symbol.for("Link._generation");
const _upAt = Symbol.for("Link._upAt");
const _downAt = Symbol.for("Link._downAt");
const _held = Symbol.for("Link._held");
const _outbox = Symbol.for("Link._outbox");
const _inbox = Symbol.for("Link._inbox");
const _delay = Symbol.for("Link._delay");
const _deliver = Symbol.for("Link._deliver");
const _transmit = Symbol.for("Link._transmit");
const _drop = Symbol.for("Link._drop");

/** How often to tell the server what this client has. */
const REPORT_INTERVAL = 2000;

/** How long without a word from the server before the connection is lost. */
const SILENCE = 3 * REPORT_INTERVAL;

/** What travels over a connection: JSON, or edits in the binary format. */
type Frame = string | Uint8Array;

/**
 * A WebSocket behind a simulated network. Each direction stays in order, as
 * it would over TCP, but every message waits for the latency, give or take
 * the jitter. Killing the connection loses whatever is in flight. Freezing
 * it holds everything sent either way while the socket stays open, like a
 * network which has gone quiet without saying so: what it held arrives if
 * it thaws before the connection is given up on.
 */
class Link {
	latency: number;
	jitter: number;
	socket: WebSocket | undefined;

	/** In flight in each direction. */
	up: number;
	down: number;

	/** Bytes of edits sent and received, and what they would be as JSON. */
	sent: number;
	received: number;
	json: number;
	onOpen: () => void;
	onMessage: (data: ToClient | Uint8Array) => void;
	onClose: () => void;
	onChange: () => void;
	declare [_generation]: number;
	declare [_upAt]: number;
	declare [_downAt]: number;
	declare [_held]: Array<{up: boolean; frame: Frame}> | undefined;
	declare [_outbox]: Frame[];
	declare [_inbox]: Frame[];

	constructor() {
		this.latency = 0;
		this.jitter = 0;
		this.socket = undefined;
		this.up = 0;
		this.down = 0;
		this.sent = 0;
		this.received = 0;
		this.json = 0;
		this.onOpen = () => {};
		this.onMessage = () => {};
		this.onClose = () => {};
		this.onChange = () => {};
		this[_generation] = 0;
		this[_upAt] = 0;
		this[_downAt] = 0;
		this[_held] = undefined;
		this[_outbox] = [];
		this[_inbox] = [];
	}

	get open(): boolean {
		return this.socket?.readyState === WebSocket.OPEN;
	}

	get frozen(): boolean {
		return this[_held] !== undefined;
	}

	set frozen(frozen: boolean) {
		const held = this[_held];
		if (frozen) {
			this[_held] ??= [];
		} else if (held) {
			this[_held] = undefined;
			for (const {up, frame} of held) {
				if (up) {
					this[_transmit](frame);
				} else {
					this[_deliver](frame);
				}
			}
		}
	}

	connect(): void {
		const generation = ++this[_generation];
		const socket = new WebSocket(new URL("socket", location.href));
		socket.binaryType = "arraybuffer";
		this.socket = socket;
		socket.onopen = () => generation === this[_generation] && this.onOpen();
		socket.onmessage = (event) => {
			if (generation !== this[_generation]) {
				return;
			}

			const frame: Frame = typeof event.data === "string"
				? event.data
				: new Uint8Array(event.data);
			if (this[_held]) {
				this[_held].push({up: false, frame});
			} else {
				this[_deliver](frame);
			}
		};
		socket.onclose = () => {
			if (generation === this[_generation]) {
				this[_drop]();
				this.onClose();
			}
		};
	}

	send(data: ToServer | Uint8Array): void {
		if (!this.socket || !this.open) {
			return;
		}

		const frame = data instanceof Uint8Array ? data : JSON.stringify(data);
		if (this[_held]) {
			this[_held].push({up: true, frame});
		} else {
			this[_transmit](frame);
		}
	}

	/** Closes the connection, losing what is in flight. */
	kill(): void {
		const socket = this.socket;
		this[_generation]++;
		this[_drop]();
		socket?.close();
		this.onClose();
	}

	// Each timer takes the oldest frame, rather than its own, so frames keep
	// their order even when timers fire out of order: a stream of edits
	// depends on it.
	[_transmit](frame: Frame): void {
		const socket = this.socket;
		const generation = this[_generation];
		this[_upAt] = this[_delay](this[_upAt]);
		this[_outbox].push(frame);
		this.up++;
		this.onChange();
		setTimeout(() => {
			if (generation === this[_generation]) {
				const frame = this[_outbox].shift()!;
				this.up--;
				socket!.send(frame);
				if (typeof frame !== "string") {
					this.sent += frame.length;
				}

				this.onChange();
			}
		}, this[_upAt] - Date.now());
	}

	[_deliver](frame: Frame): void {
		const generation = this[_generation];
		this[_downAt] = this[_delay](this[_downAt]);
		this[_inbox].push(frame);
		this.down++;
		setTimeout(() => {
			if (generation === this[_generation]) {
				const frame = this[_inbox].shift()!;
				this.down--;
				if (typeof frame === "string") {
					this.onMessage(JSON.parse(frame));
				} else {
					this.received += frame.length;
					this.onMessage(frame);
				}
			}
		}, this[_downAt] - Date.now());
	}

	[_delay](at: number): number {
		const delay = this.latency + (Math.random() * 2 - 1) * this.jitter;
		return Math.max(at, Date.now() + Math.max(0, delay));
	}

	[_drop](): void {
		this.socket = undefined;
		this.up = this.down = 0;
		this[_upAt] = this[_downAt] = 0;
		this[_outbox] = [];
		this[_inbox] = [];
		if (this[_held]) {
			this[_held] = [];
		}
	}
}

const utf8 = new TextEncoder();

/** How many bytes a message takes as JSON. */
function jsonSize(message: StateMessage): number {
	return utf8.encode(JSON.stringify(message)).length;
}

function formatBytes(bytes: number): string {
	return bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} kB`;
}

/** A box to draw over the text, relative to it. */
interface Mark {
	kind: "caret" | "range";
	id: string;
	left: number;
	top: number;
	width: number;
	height: number;
}

/** The rectangle of the caret at an index: an edge of a character beside it. */
function caretRect(
	area: ContentAreaElement,
	index: number,
): {left: number; top: number; height: number} | undefined {
	const [node, offset] = area.nodeOffsetAt(index);
	if (!node) {
		return undefined;
	}

	const range = document.createRange();
	range.setStart(node, offset);
	range.collapse(true);
	let rect: DOMRect | undefined = range.getClientRects()[0];
	if (!rect) {
		// An empty line has no text to measure.
		const child = node.childNodes[offset] ?? node;
		const element = child instanceof Element ? child : child.parentElement;
		rect = element?.getBoundingClientRect();
	}

	return rect && {left: rect.left, top: rect.top, height: rect.height};
}

/** Where to draw the selections of the others, relative to `origin`. */
function marksOf(
	state: EditableState,
	area: ContentAreaElement,
	origin: DOMRect,
): Mark[] {
	const marks: Mark[] = [];
	for (const {id, selection: {start, end, direction}} of state.peers) {
		if (start !== end) {
			const range = document.createRange();
			const [startNode, startOffset] = area.nodeOffsetAt(start);
			const [endNode, endOffset] = area.nodeOffsetAt(end);
			if (startNode && endNode) {
				range.setStart(startNode, startOffset);
				range.setEnd(endNode, endOffset);
				for (const {left, top, width, height} of range.getClientRects()) {
					marks.push({
						kind: "range",
						id,
						left: left - origin.left,
						top: top - origin.top,
						width,
						height,
					});
				}
			}
		}

		const rect = caretRect(area, direction === "backward" ? start : end);
		if (rect) {
			marks.push({
				kind: "caret",
				id,
				left: rect.left - origin.left,
				top: rect.top - origin.top,
				width: 2,
				height: rect.height,
			});
		}
	}

	return marks;
}

/**
 * The carets and selections of the others, drawn over the editor beside it.
 * Where they go is measured once the text is in the page.
 */
function *Peers(
	this: Context<{state: EditableState}>,
	{state}: {state: EditableState},
) {
	let marks: Mark[] = [];
	const onresize = () => this.refresh();
	window.addEventListener("resize", onresize);
	this.cleanup(() => window.removeEventListener("resize", onresize));
	for ({state} of this) {
		this.after((el: HTMLElement) => {
			const area =
				el.parentElement?.querySelector<ContentAreaElement>("content-area");
			if (!area) {
				return;
			}

			const next = marksOf(state, area, el.getBoundingClientRect());
			if (JSON.stringify(next) !== JSON.stringify(marks)) {
				this.refresh(() => {
					marks = next;
				});
			}
		});
		yield (
			<div class="peers" aria-hidden="true">
				{marks.map(({kind, id, left, top, width, height}) => (
					<div
						class={kind}
						data-peer={id}
						style={{
							left: `${left}px`,
							top: `${top}px`,
							width: `${width}px`,
							height: `${height}px`,
							background: colorOf(id),
						}}
					>
						{kind === "caret" && <span>{id}</span>}
					</div>
				))}
			</div>
		);
	}
}

function *Client(this: Context) {
	let state: EditableState | undefined;
	let id: string | undefined;
	let welcomed = false;

	/** Whether to start again from a snapshot of every edit. */
	let whole = false;
	let wanted = true;
	let refused = "";

	/** Edits sent which the server has not yet said it has. */
	let unconfirmed: StateMessage[] = [];
	let heard = 0;
	let attempts = 0;
	let retryAt = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	const link = new Link();

	/** The streams of edits each way, which start afresh with each connection. */
	let encoder = new MessageEncoder();
	let decoder = new MessageDecoder();

	/**
	 * Shows the others nowhere, until the server says where they are: those in
	 * `peers`, and those whose presence is waiting for an edit.
	 */
	const others = new Set<string>();
	const clearPeers = (): void => {
		for (const id of others) {
			state?.removePeer(id);
		}

		others.clear();
	};

	/** Every edit so far, while they are being reviewed. */
	let history: Map<string, StateMessage> | undefined;
	let loaded = false;

	/** Edits to take back once this client has all of the history. */
	let rejected: EditId[] | undefined;

	const record = (messages: StateMessage[]): void => {
		for (const message of messages) {
			history?.set(keyOf(message.id), message);
		}
	};

	const openReview = async (): Promise<void> => {
		// The page has only the end of the history, and not when edits were
		// made. The server has it all. Edits made meanwhile are recorded too.
		const opened = history = new Map<string, StateMessage>();
		loaded = false;
		record(unconfirmed);
		state?.select(undefined);
		this.refresh();
		try {
			const response = await fetch("history", {cache: "no-store"});
			if (!response.ok) {
				throw new Error(`The server said ${response.status}`);
			}

			const messages = decodeMessages(
				new Uint8Array(await response.arrayBuffer()),
			);
			if (history === opened) {
				this.refresh(() => {
					record(messages);
					loaded = true;
				});
			}
		} catch (err) {
			console.error(err);
			if (history === opened) {
				this.refresh(() => {
					history = undefined;
				});
			}
		}
	};

	/**
	 * Starts again from a snapshot of every edit, which has what this client
	 * needs and has not got.
	 */
	const startAgain = (): void => {
		whole = true;
		attempts = 0;
		link.kill();
	};

	const reject = (ids: EditId[]): string => {
		try {
			return state!.revert(ids)
				? "Rejected."
				: "There was nothing left of it to take back.";
		} catch (err) {
			if (!(err instanceof TrimmedError)) {
				throw err;
			} else if (!link.open || !welcomed) {
				return "That change is from before this page was opened. Reconnect to reject it.";
			}

			// It is taken back once this client has it.
			rejected = ids;
			startAgain();
			return "Rejected.";
		}
	};

	const sendEdits = (messages: StateMessage[]): void => {
		if (messages.length) {
			link.send(encoder.encode(messages));
			for (const message of messages) {
				link.json += jsonSize(message);
			}
		}
	};

	const confirm = (version: StateVersion): void => {
		unconfirmed = unconfirmed.filter((message) => !covers(version, message.id));
	};

	link.onMessage = (data) => this.refresh(() => {
		heard = Date.now();
		if (data instanceof Uint8Array) {
			let messages: StateMessage[];
			try {
				messages = decoder.decode(data);
			} catch (err) {
				// The stream is broken: start a new connection.
				console.error(err);
				link.kill();
				return;
			}

			try {
				for (const message of messages) {
					link.json += jsonSize(message);
					record([message]);
					state?.receive(message);
				}
			} catch (err) {
				if (!(err instanceof TrimmedError)) {
					throw err;
				}

				// Someone came back with an edit from before the snapshot this
				// client joined from.
				startAgain();
			}

			return;
		}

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
					id = data.id;
					// The same copy, with its undo history, if it is starting again.
					const last = state;
					state = new EditableState({
						id,
						snapshot: data.snapshot,
						saved:
							last &&
							{
								id,
								snapshot: data.snapshot,
								history: last
									.save()
									.history.map((step) => ({...step, edit: undefined})),
							},
						// Each edit says when it was made, for the history.
						now: Date.now,
						send(message) {
							unconfirmed.push(message);
							record([message]);
							if (welcomed) {
								sendEdits([message]);
							}
						},
						share(presence) {
							if (welcomed) {
								link.send(encoder.encodePresence(presence));
							}
						},
					});
					whole = false;
					if (last) {
						for (const message of unconfirmed) {
							state.receive(message);
						}

						confirm(data.snapshot.trimmed);
						sendEdits(unconfirmed);
						if (!history) {
							state.select(last.selection);
						}
					}

					if (rejected) {
						state.revert(rejected);
						rejected = undefined;
					}
				} else {
					// What this client missed follows the welcome.
					confirm(data.version);
					sendEdits(unconfirmed);
					const presence = state?.presence();
					if (presence) {
						link.send(encoder.encodePresence(presence));
					}
				}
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
		encoder = new MessageEncoder();
		decoder = new MessageDecoder({
			onPresence: (presence) => {
				others.add(presence.id);
				state?.receivePresence(presence);
			},
		});
		link.send({
			type: "hello",
			protocol: PROTOCOL,
			id,
			version: state && state.version,
			reach: state && state.reach,
			whole,
		});
	});
	link.onClose = () => {
		welcomed = false;
		clearPeers();
		reconnect();
	};
	link.onChange = () => this.refresh();

	link.connect();
	const timer = setInterval(() => this.refresh(() => {
		if (link.open && welcomed && state) {
			link.send({type: "version", version: state.version, reach: state.reach});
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
			<main
				data-connected={String(connected)}
				class={history ? "reviewing" : ""}
			>
				<header>
					<strong>{id ?? "…"}</strong>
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
					<button
						aria-pressed={String(!!history)}
						disabled={!state || (!history && !connected)}
						onclick={() => {
							if (history) {
								this.refresh(() => {
									history = undefined;
								});
							} else {
								void openReview();
							}
						}}
					>
						{history ? "Back to editing" : "Review changes"}
					</button>
					<span class="status">
						{status}
						{unconfirmed.length ? ` · ${unconfirmed.length} unconfirmed` : ""}
					</span>
				</header>
				<fieldset class="network" hidden={!!history}>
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
					<a href="/new">New document</a>
					<a href="history" class="download">Download the history</a>
					<span class="bytes">
						Edits: {formatBytes(link.sent + link.received)}, which would be{" "}
						{formatBytes(link.json)} as JSON
					</span>
				</fieldset>
				{state && history
					? loaded
						? (
							<ReviewPane
								messages={history}
								onreject={(ids: EditId[]) => {
									let result = "";
									this.refresh(() => {
										result = reject(ids);
									});
									return result;
								}}
								onundo={state.canUndo()
									? () => this.refresh(() => {
										state!.undo();
									})
									: undefined}
							/>
						)
						: <p>Loading the history…</p>
					: state
					? (
						<div class="document">
							<Editable
								state={state}
								onstatechange={() => this.refresh()}
								onstateerror={(ev: CustomEvent) => {
									// As when it receives one, for an edit which came while an
									// IME was composing.
									if (ev.detail.error instanceof TrimmedError) {
										ev.preventDefault();
										startAgain();
									}
								}}
							>
								<div class="editable" contenteditable="true" spellcheck={false}>
									{state.value}
								</div>
							</Editable>
							<Peers state={state} />
						</div>
					)
					: (
						<p>Connecting…</p>
					)}
			</main>
		);
	}
}

renderer.render(<Client />, document.body);
