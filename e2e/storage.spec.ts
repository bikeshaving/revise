import {spawn} from "node:child_process";
import type {ChildProcess} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import {expect, test} from "@playwright/test";

import {covers, PROTOCOL} from "../examples/server/protocol.ts";
import type {ToClient} from "../examples/server/protocol.ts";
import {MessageDecoder, MessageEncoder, verifyHistory} from "../src/format.ts";
import {EditableState, TrimmedError} from "../src/state.ts";
import type {StateMessage} from "../src/state.ts";

const port = (Number(process.env.PORT) || 3456) + 60;
const base = `http://localhost:${port}/d/crash/`;

const pause = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

function start(data: string): ChildProcess {
	return spawn(
		"bun",
		["examples/server/server.ts"],
		{
			env: {
				...process.env,
				PORT: String(port),
				DATA: data,
				CHECKPOINT: "100",
				GRACE: "300",
				IDLE: "300",
				NODE_PATH: "website/node_modules",
			},
			stdio: "ignore",
		},
	);
}

/** A client without a page, which types whenever it can. */
class Typist {
	state: EditableState | undefined;
	unconfirmed: StateMessage[];
	confirmed: string[];

	/** Edits by others which it has been shown. */
	shown: string[];
	socket: WebSocket | undefined;
	stopped: boolean;

	/** Whether to start again from a snapshot of every edit. */
	whole: boolean;

	constructor() {
		this.state = undefined;
		this.unconfirmed = [];
		this.confirmed = [];
		this.shown = [];
		this.socket = undefined;
		this.stopped = false;
		this.whole = false;
	}

	connect(): void {
		const encoder = new MessageEncoder();
		const decoder = new MessageDecoder();
		const socket = new WebSocket(base.replace("http", "ws") + "socket");
		socket.binaryType = "arraybuffer";
		let welcomed = false;
		const post = (messages: StateMessage[]) => {
			if (welcomed && socket.readyState === 1 && messages.length) {
				socket.send(encoder.encode(messages));
			}
		};
		socket.onopen = () => {
			this.socket = socket;
			const {state} = this;
			socket.send(
				JSON.stringify({
					type: "hello",
					protocol: PROTOCOL,
					id: state?.id,
					version: state?.version,
					reach: state?.reach,
					whole: this.whole,
				}),
			);
		};
		socket.onmessage = ({data}) => {
			if (typeof data !== "string") {
				for (const message of decoder.decode(new Uint8Array(data))) {
					try {
						this.state!.receive(message);
					} catch (err) {
						if (!(err instanceof TrimmedError)) throw err;
						this.whole = true;
						socket.close();
						return;
					}
					this.shown.push(message.id.join("@"));
				}
				return;
			}

			const reply = JSON.parse(data) as ToClient;
			if (reply.type === "refused") {
				throw new Error(reply.reason);
			} else if ("snapshot" in reply) {
				welcomed = true;
				const last = this.state;
				this.whole = false;
				this.state = new EditableState({
					saved:
						last &&
						{
							id: reply.id,
							snapshot: reply.snapshot,
							history: last
								.save()
								.history.map((step) => ({...step, edit: undefined})),
						},
					id: reply.id,
					snapshot: reply.snapshot,
					undoLimit: 5,
					send: (message) => {
						this.unconfirmed.push(message);
						this.post(message);
					},
				});
				for (const message of this.unconfirmed) this.state.receive(message);
				post(this.unconfirmed);
			} else {
				this.unconfirmed = this.unconfirmed.filter((message) => {
					const isSaved = covers(reply.version, message.id);
					if (isSaved) this.confirmed.push(message.id.join("@"));
					return !isSaved;
				});
				if (reply.type === "welcome") {
					welcomed = true;
					post(this.unconfirmed);
				}
			}
		};
		socket.onclose = () => {
			welcomed = false;
			if (!this.stopped) setTimeout(() => this.connect(), 100);
		};
		socket.onerror = () => {};
		this.post = (message) => post([message]);
		this.report = () => {
			if (welcomed && socket.readyState === 1) {
				const {version, reach} = this.state!;
				socket.send(JSON.stringify({type: "version", version, reach}));
			}
		};
	}

	post(_message: StateMessage): void {}
	report(): void {}

	type(char: string): void {
		const {state} = this;
		if (!state) return;
		const at = Math.floor(Math.random() * (state.value.length + 1));
		if (Math.random() < 0.1) {
			state.undo();
		} else {
			state.setValue(state.value.slice(0, at) + char + state.value.slice(at));
		}
	}
}

test("nothing anyone saw is lost when the server is killed", async () => {
	test.setTimeout(60_000);
	const data = join(mkdtempSync(join(tmpdir(), "revise-")), "documents.db");
	let server = start(data);
	const typists = [new Typist(), new Typist(), new Typist()];
	try {
		for (const typist of typists) typist.connect();
		const typing = setInterval(() => {
			typists.forEach((typist, i) => typist.type("xyz"[i]));
		}, 15);
		const reporting = setInterval(() => {
			for (const typist of typists) typist.report();
		}, 50);
		for (let i = 0; i < 6; i++) {
			// Wait for it to be up and saving, then kill it at any moment.
			const before = typists[0].confirmed.length;
			await expect
				.poll(() => typists[0].confirmed.length, {timeout: 15_000})
				.toBeGreaterThan(before);
			await pause(Math.random() * 400);
			server.kill("SIGKILL");
			await new Promise((resolve) => server.once("exit", resolve));
			server = start(data);
		}

		clearInterval(typing);
		// They may agree already, with nothing to send, before it is back up.
		await expect
			.poll(
				() => fetch(base + "state").then(({ok}) => ok, () => false),
				{timeout: 15_000},
			)
			.toBe(true);
		await expect.poll(
			() => typists.every(({unconfirmed, state}) =>
				!unconfirmed.length && state!.value === typists[0].state!.value),
			{timeout: 20_000},
		).toBe(true);
		clearInterval(reporting);
		const state = await (await fetch(base + "state")).json();
		expect(state.value).toBe(typists[0].state!.value);

		// Everyone leaves, so it signs the rest and lets go of the document.
		for (const typist of typists) {
			typist.stopped = true;
			typist.socket!.close();
		}
		await pause(1500);
		const bytes = await (await fetch(base + "history")).arrayBuffer();
		// The download is a file, with its signature.
		expect(Buffer.from(bytes).toString("latin1", 0, 11)).toBe(
			"\xedEDITS\r\n\0\n\x01",
		);
		const {messages, covered} = await verifyHistory(new Uint8Array(bytes));
		expect(covered).toBe(messages.length);
		const kept = messages.map(({id}) => id.join("@"));
		expect(new Set(kept).size).toBe(kept.length);
		const has = new Set(kept);
		for (const {confirmed, shown} of typists) {
			expect(confirmed.length).toBeGreaterThan(50);
			expect(confirmed.filter((id) => !has.has(id))).toEqual([]);
			expect(shown.filter((id) => !has.has(id))).toEqual([]);
		}

		// The history alone makes the same document, as does what it reads back.
		const replayed = new EditableState();
		for (const message of messages) replayed.receive(message);
		expect(replayed.value).toBe(state.value);
		expect((await (await fetch(base + "state")).json()).value).toBe(
			state.value,
		);
		console.info(`${messages.length} edits through 6 kills`);
	} finally {
		for (const typist of typists) {
			typist.stopped = true;
			typist.socket?.close();
		}
		server.kill();
	}
});

test("a client which sends nonsense goes alone", async () => {
	const data = join(mkdtempSync(join(tmpdir(), "revise-")), "documents.db");
	const server = start(data);
	const good = new Typist();
	try {
		good.connect();
		await expect.poll(() => !!good.state, {timeout: 15_000}).toBe(true);
		const goodSocket = good.socket;
		const hello = JSON.stringify({type: "hello", protocol: PROTOCOL});
		const codes = await Promise.all(
			[
				[hello, `{"type":"version"}`],
				[hello, `{"type":"version","version":{"a":"b"}}`],
				[hello, `{"type":"version","version":{},"reach":[1]}`],
				[hello, "{"],
				["null"],
				[`{"type":"hello","protocol":${PROTOCOL},"id":1}`],
				[`{"type":"hello","protocol":${PROTOCOL},"id":"x","version":[]}`],
			].map((frames) => new Promise<number>((resolve) => {
				const socket = new WebSocket(base.replace("http", "ws") + "socket");
				socket.onopen = () => frames.forEach((frame) => socket.send(frame));
				socket.onclose = ({code}) => resolve(code);
			})),
		);
		expect(codes).toEqual(codes.map(() => 1007));
		good.type("a");
		await expect.poll(() => {
			good.report();
			return good.unconfirmed.length;
		}).toBe(0);
		expect(good.socket).toBe(goodSocket);
	} finally {
		good.stopped = true;
		good.socket?.close();
		server.kill();
	}
});

test("a client which breaks the rules disturbs nobody else", async () => {
	const data = join(mkdtempSync(join(tmpdir(), "revise-")), "documents.db");
	const server = start(data);
	const good = new Typist();
	const bad = new Typist();
	try {
		good.connect();
		bad.connect();
		await expect
			.poll(() => !!(good.state && bad.state), {timeout: 15_000})
			.toBe(true);
		good.type("a");
		const {id, version} = bad.state!;
		bad.stopped = true;
		const socket = bad.socket!;
		const closed = new Promise<number>((resolve) => {
			socket.onclose = ({code}) => resolve(code);
		});
		// For a document of a length it never had.
		bad.post({
			id: [version.server + 1, id],
			parents: [[version.server, "server"]],
			edit: [5000, "", "bad", 5000],
		});
		good.type("b");
		expect(await closed).toBe(1007);
		const goodSocket = good.socket;
		await expect.poll(() => {
			good.report();
			return good.unconfirmed.length;
		}).toBe(0);
		expect(good.socket).toBe(goodSocket);
		const state = await (await fetch(base + "state")).json();
		expect(state.value).toBe(good.state!.value);
		expect(state.value).not.toContain("bad");
	} finally {
		good.stopped = bad.stopped = true;
		good.socket?.close();
		server.kill();
	}
});
