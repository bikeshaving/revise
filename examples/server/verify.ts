/**
 * Checks a history from the collaboration server, and says what it shows:
 *
 *     bun examples/server/verify.ts history.revise
 *     bun examples/server/verify.ts http://localhost:3000/d/demo/
 *
 * Given a document's page, it downloads the history and checks that the server's key
 * signed it. It reports which edits the checkpoints cover, and how much of
 * the text arrived each way (typed, pasted and so on), as the clients said.
 */
import {readFileSync} from "node:fs";

import {verifyHistory} from "../../src/format.ts";

const source = process.argv[2];
if (!source) {
	console.error("Usage: bun examples/server/verify.ts <file or document URL>");
	process.exit(1);
}

let bytes: Uint8Array;
let trusted: string | undefined;
if (/^https?:/.test(source)) {
	const base = source.replace(/\/$/, "");
	bytes = new Uint8Array(await (await fetch(base + "/history")).arrayBuffer());
	trusted = (await (await fetch(base + "/key")).json()).key;
} else {
	bytes = readFileSync(source);
}

const {messages, checkpoints, covered} = await verifyHistory(bytes);
const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");
for (const checkpoint of checkpoints) {
	if (trusted && hex(checkpoint.key) !== trusted) {
		console.error("A checkpoint is signed by a key other than the server's.");
		process.exit(1);
	}
}

const date = (time: number): string => new Date(time).toISOString();
console.info(`${messages.length} edits, ${checkpoints.length} checkpoints.`);
if (checkpoints.length) {
	const first = checkpoints[0];
	const last = checkpoints[checkpoints.length - 1];
	console.info(
		`Signed${trusted ? " by the server's key" : ""}: the first ${covered} ` +
			`edits, between ${date(first.time)} and ${date(last.time)} by the ` +
			`server's clock. Keys: ${[...new Set(checkpoints.map((c) => hex(c.key)))].map((key) => key.slice(0, 16) + "…").join(", ")}`,
	);
}

/** Characters inserted, by how they arrived. */
const inserted = new Map<string, number>();
let timed = 0;
for (const message of messages) {
	if (message.time !== undefined) {
		timed++;
	}

	const parts = message.edit ?? [];
	for (let i = 2; i < parts.length; i += 3) {
		const how = message.source ?? (message.edit ? "unknown" : "revert");
		inserted.set(how, (inserted.get(how) ?? 0) + (parts[i] as string).length);
	}
}

console.info(`${timed} edits say when they were made.`);
for (const [how, count] of inserted) {
	console.info(`  ${how}: ${count} characters inserted`);
}
