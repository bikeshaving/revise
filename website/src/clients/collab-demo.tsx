/**
 * Three copies of one document, kept in sync over a simulated network.
 *
 * Each pane is an Editable over its own EditableState with a distinct site.
 * Messages travel as JSON through a queue for each pair of panes, and arrive
 * after a delay. A pane which is offline neither sends nor receives: its
 * messages wait in the queues, and are delivered in a shuffled order when it
 * comes back.
 */
import {createElement} from "@b9g/crank/crank.js";
import type {Context} from "@b9g/crank/crank.js";
import {Editable, EditableState} from "@b9g/crankeditable";
import type {ContentAreaElement} from "@b9g/revise/contentarea.js";
import {Edit} from "@b9g/revise/edit.js";
import {mapSelection} from "@b9g/revise/state.js";
import type {ReplicaMessage, SelectionRange} from "@b9g/revise/state.js";

interface Peer {
	name: string;
	color: string;
	state: EditableState;
	online: boolean;
}

interface Packet {
	from: Peer;
	to: Peer;
	data: string;
	due: number;
}

const PEERS = [
	{name: "Alice", color: "#f472b6"},
	{name: "Bob", color: "#60a5fa"},
	{name: "Carol", color: "#34d399"},
];

/** Time between messages delivered after a reconnect. */
const STAGGER = 120;

function shuffle<T>(array: Array<T>): Array<T> {
	for (let i = array.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[array[i], array[j]] = [array[j], array[i]];
	}

	return array;
}

/** The selection in `area`, if the document's selection is inside it. */
function selectionIn(area: ContentAreaElement | null): SelectionRange | undefined {
	const selection = document.getSelection();
	if (
		!area ||
		!selection ||
		!selection.anchorNode ||
		!area.contains(selection.anchorNode) ||
		!area.contains(document.activeElement)
	) {
		return undefined;
	}

	return area.getSelectionRange();
}

function renderLines(state: EditableState) {
	const lines = state.value.split("\n");
	if (lines[lines.length - 1] === "") {
		lines.pop();
	}

	let cursor = 0;
	return lines.map((line) => {
		const key = state.keyer.keyAt(cursor);
		cursor += line.length + 1;
		return <div key={key}>{line || <br />}</div>;
	});
}

export function* CollabDemo(
	this: Context<{initial: string}>,
	{initial}: {initial: string},
) {
	let latency = 500;
	let jitter = true;
	let packets: Array<Packet> = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	let root: HTMLElement | undefined;

	const peers: Array<Peer> = PEERS.map(({name, color}) => {
		const peer: Peer = {
			name,
			color,
			online: true,
			state: new EditableState({
				value: initial,
				site: name.toLowerCase(),
				send: (message) => send(peer, message),
			}),
		};
		return peer;
	});

	const delay = () => latency * (jitter ? 0.25 + Math.random() * 1.5 : 1);

	const send = (from: Peer, message: ReplicaMessage) => {
		const data = JSON.stringify(message);
		const now = Date.now();
		for (const to of peers) {
			if (to !== from) {
				packets.push({from, to, data, due: now + delay()});
			}
		}

		schedule();
	};

	const canTravel = (packet: Packet) => packet.from.online && packet.to.online;

	const schedule = () => {
		clearTimeout(timer);
		timer = undefined;
		let next = Infinity;
		for (const packet of packets) {
			if (canTravel(packet)) {
				next = Math.min(next, packet.due);
			}
		}

		if (next < Infinity) {
			timer = setTimeout(deliver, Math.max(0, next - Date.now()));
		}
	};

	const areaOf = (peer: Peer) =>
		root?.querySelector<ContentAreaElement>(
			`[data-peer="${peer.name.toLowerCase()}"] content-area`,
		) ?? null;

	const deliver = () => {
		const now = Date.now();
		const ready = packets
			.filter((packet) => canTravel(packet) && packet.due <= now)
			.sort((a, b) => a.due - b.due);
		packets = packets.filter((packet) => !ready.includes(packet));

		// The Editable restores the caret by index, so move the caret of the
		// pane being typed in past whatever arrives before it.
		const carets = new Map<Peer, {value: string; selection: SelectionRange}>();
		for (const {to} of ready) {
			const selection = !carets.has(to) && selectionIn(areaOf(to));
			if (selection) {
				carets.set(to, {value: to.state.value, selection});
			}
		}

		for (const {to, data} of ready) {
			to.state.receive(JSON.parse(data));
		}

		this.refresh();
		for (const [peer, {value, selection}] of carets) {
			const edit = Edit.diff(value, peer.state.value);
			const {start, end, direction} = mapSelection(selection, edit);
			areaOf(peer)?.setSelectionRange(start, end, direction);
		}

		schedule();
	};

	const setOnline = (peer: Peer, online: boolean) => {
		peer.online = online;
		if (online) {
			// Everything held back for this pane goes out in a random order.
			const held = shuffle(
				packets.filter(
					(packet) =>
						(packet.from === peer || packet.to === peer) && canTravel(packet),
				),
			);
			const now = Date.now();
			const stagger = Math.min(STAGGER, latency / 4);
			held.forEach((packet, i) => {
				packet.due = now + latency + i * stagger;
			});
		}

		schedule();
		this.refresh();
	};

	const reset = () => {
		packets = [];
		for (const peer of peers) {
			peer.online = true;
			peer.state.reset(initial);
		}

		schedule();
		this.refresh();
	};

	this.cleanup(() => clearTimeout(timer));
	this.after((el: HTMLElement) => {
		root = el;
	});

	for ({initial} of this) {
		const synced =
			packets.length === 0 &&
			peers.every(
				(peer) => peer.online && peer.state.value === peers[0].state.value,
			);
		const offline = peers.filter((peer) => !peer.online);
		let status: string;
		if (synced) {
			status = "✓ In sync";
		} else if (offline.length) {
			status = `${offline.map((peer) => peer.name).join(" and ")} offline, ${packets.length} waiting`;
		} else {
			status = `${packets.length} in flight`;
		}

		yield (
			<div class="collab" data-synced={synced ? "true" : "false"}>
				<div class="collab-controls">
					<label>
						Latency{" "}
						<input
							type="range"
							min="0"
							max="3000"
							step="100"
							value={latency}
							aria-label="Latency"
							oninput={(ev: Event) => {
								latency = Number((ev.target as HTMLInputElement).value);
								this.refresh();
							}}
						/>{" "}
						<span class="collab-latency">{latency} ms</span>
					</label>
					<label>
						<input
							type="checkbox"
							checked={jitter}
							onchange={(ev: Event) => {
								jitter = (ev.target as HTMLInputElement).checked;
							}}
						/>{" "}
						Jitter
					</label>
					<button onclick={reset}>Reset</button>
					<span class={"collab-status" + (synced ? " collab-synced" : "")}>
						{status}
					</span>
				</div>
				<div class="collab-panes">
					{peers.map((peer) => {
						const outgoing = packets.filter((p) => p.from === peer).length;
						const incoming = packets.filter((p) => p.to === peer).length;
						return (
							<div
								key={peer.name}
								class={"collab-pane" + (peer.online ? "" : " collab-offline")}
								data-peer={peer.name.toLowerCase()}
								style={{"--peer-color": peer.color}}
							>
								<div class="collab-pane-header">
									<span class="collab-name">{peer.name}</span>
									<span class="collab-queues" title="Messages waiting to leave and to arrive">
										↑{outgoing} ↓{incoming}
									</span>
									<label>
										<input
											type="checkbox"
											checked={peer.online}
											aria-label={`${peer.name} online`}
											onchange={(ev: Event) =>
												setOnline(peer, (ev.target as HTMLInputElement).checked)
											}
										/>{" "}
										Online
									</label>
								</div>
								<Editable state={peer.state} onstatechange={() => this.refresh()}>
									<div
										class="editable collab-editable"
										contenteditable="true"
										spellcheck={false}
									>
										{renderLines(peer.state)}
									</div>
								</Editable>
								<div class="collab-pane-footer">
									<button
										disabled={!peer.state.canUndo()}
										onclick={() => {
											peer.state.undo();
											this.refresh();
										}}
									>
										Undo
									</button>
									<button
										disabled={!peer.state.canRedo()}
										onclick={() => {
											peer.state.redo();
											this.refresh();
										}}
									>
										Redo
									</button>
								</div>
							</div>
						);
					})}
				</div>
			</div>
		);
	}
}
