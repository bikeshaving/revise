import {suite} from "uvu";
import * as Assert from "uvu/assert";

import {Edit} from "../src/edit";
import {
	generateCheckpointKeys,
	HistoryChain,
	MessageEncoder,
	verifyHistory,
	verifySignature,
} from "../src/format";
import type {Checkpoint} from "../src/format";
import {EditableState} from "../src/state";
import type {StateMessage} from "../src/state";

const test = suite("Provenance");

/** A history of typing, with times and how each edit came about. */
function typing(text: string): StateMessage[] {
	const sent: StateMessage[] = [];
	let time = 1_700_000_000_000;
	const state = new EditableState({
		id: "ann",
		author: "u1",
		now: () => (time += 150),
		send: (message) => sent.push(message),
	});
	for (const char of text) {
		const length = state.value.length;
		state.applyEdit(new Edit([length, "", char, length]), "type");
	}

	state.applyEdit(new Edit([0, "", "Pasted. ", text.length]), "paste");
	return sent;
}

function joined(parts: Uint8Array[]): Uint8Array {
	const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
	let at = 0;
	for (const part of parts) {
		bytes.set(part, at);
		at += part.length;
	}

	return bytes;
}

async function rejects(
	promise: Promise<unknown>,
	pattern: RegExp,
): Promise<void> {
	try {
		await promise;
	} catch (err) {
		Assert.match((err as Error).message, pattern);
		return;
	}

	Assert.unreachable("did not throw");
}

test("a checkpoint covers the history before it", async () => {
	const keys = await generateCheckpointKeys();
	const messages = typing("hello");
	const chain = new HistoryChain("doc");
	chain.add(messages.slice(0, 3));
	const first = await chain.checkpoint(1000, keys);
	chain.add(messages.slice(3));
	const second = await chain.checkpoint(2000, keys);
	Assert.is(first.count, 3);
	Assert.is(second.count, messages.length);
	Assert.ok(await verifySignature(first));
	Assert.ok(await verifySignature(second));

	const check = new HistoryChain("doc");
	check.add(messages.slice(0, 3));
	await check.verify(first);
	check.add(messages.slice(3));
	await check.verify(second);
});

test("a changed history fails its checkpoint", async () => {
	const keys = await generateCheckpointKeys();
	const messages = typing("hello");
	const chain = new HistoryChain("doc");
	chain.add(messages);
	const checkpoint = await chain.checkpoint(1000, keys);
	const changed = structuredClone(messages);
	changed[2].time! += 1;
	const check = new HistoryChain("doc");
	check.add(changed);
	await rejects(check.verify(checkpoint), /does not match/);

	const other = new HistoryChain("other");
	other.add(messages);
	await rejects(other.verify(checkpoint), /is for doc/);
});

test("a forged checkpoint fails", async () => {
	const keys = await generateCheckpointKeys();
	const chain = new HistoryChain("doc");
	chain.add(typing("hi"));
	const checkpoint = await chain.checkpoint(1000, keys);
	const later: Checkpoint = {...checkpoint, time: 5000};
	Assert.not.ok(await verifySignature(later));
	const garbage: Checkpoint = {...checkpoint, key: new Uint8Array([1, 2, 3])};
	Assert.not.ok(await verifySignature(garbage));
});

test("a history kept as a stream checks out", async () => {
	const keys = await generateCheckpointKeys();
	const messages = typing("hello, world");
	const chain = new HistoryChain("doc");
	const encoder = new MessageEncoder();
	const parts: Uint8Array[] = [];
	parts.push(encoder.encodeHeader());
	parts.push(encoder.encode(messages.slice(0, 5)));
	chain.add(messages.slice(0, 5));
	const first = await chain.checkpoint(1000, keys);
	// Messages which arrive while the checkpoint is signed go before it.
	parts.push(encoder.encode(messages.slice(5, 8)));
	chain.add(messages.slice(5, 8));
	parts.push(encoder.encodeCheckpoint(first));
	parts.push(encoder.encode(messages.slice(8)));
	chain.add(messages.slice(8));
	parts.push(encoder.encodeCheckpoint(await chain.checkpoint(2000, keys)));

	const verified = await verifyHistory(joined(parts));
	Assert.is(verified.messages.length, messages.length);
	Assert.is(verified.checkpoints.length, 2);
	Assert.is(verified.covered, messages.length);
	Assert.equal(
		verified.messages.map((message) => message.source),
		messages.map((message) => message.source),
	);

	// A checkpoint ahead of the messages it covers is out of place.
	const early = new MessageEncoder();
	await rejects(
		verifyHistory(
			joined([early.encodeCheckpoint(first), early.encode(messages)]),
		),
		/out of place/,
	);
});

test("records from later versions do not break a checkpoint", async () => {
	const keys = await generateCheckpointKeys();
	const messages = typing("hello");
	const chain = new HistoryChain("doc");
	// A later version may give messages fields which this one doesn't know.
	chain.add(
		messages.map((message) => ({...message, device: "phone"}) as StateMessage),
	);
	const encoder = new MessageEncoder();
	const parts: Uint8Array[] = [];
	for (const message of messages) {
		// Here such a field is a record of kind 9.
		parts.push(encoder.encode(message), new Uint8Array([0x69, 2, 1, 7]));
	}

	parts.push(encoder.encodeCheckpoint(await chain.checkpoint(1000, keys)));
	const verified = await verifyHistory(joined(parts));
	Assert.is(verified.covered, messages.length);
});

test("a clock which goes back does not spoil the history", async () => {
	const keys = await generateCheckpointKeys();
	const [a, b, c] = typing("ab");
	const encoder = new MessageEncoder();
	const chain = new HistoryChain("doc");
	chain.add(a);
	const first = await chain.checkpoint(2000, keys);
	chain.add(b);
	const second = await chain.checkpoint(1000, keys);
	// Carried on from there, as after a restart.
	const resumed = new HistoryChain("doc", second);
	resumed.add(c);
	const third = await resumed.checkpoint(1500, keys);
	Assert.equal([first.time, second.time, third.time], [2000, 2000, 2000]);
	const {covered, chain: checked} = await verifyHistory(
		joined([
			encoder.encode(a),
			encoder.encodeCheckpoint(first),
			encoder.encode(b),
			encoder.encodeCheckpoint(second),
			encoder.encode(c),
			encoder.encodeCheckpoint(third),
		]),
	);
	Assert.is(covered, 3);
	Assert.is((await checked!.checkpoint(1, keys)).time, 2000);
	Assert.is((await checked!.checkpoint(3000, keys)).time, 3000);
});

test("a chain carries on from a checkpoint", async () => {
	const keys = await generateCheckpointKeys();
	const messages = typing("hello");
	const whole = new HistoryChain("doc");
	whole.add(messages.slice(0, 3));
	const first = await whole.checkpoint(1000, keys);
	whole.add(messages.slice(3));
	const rest = new HistoryChain("doc", first);
	Assert.is(rest.count, 3);
	rest.add(messages.slice(3));
	await whole.verify(await rest.checkpoint(2000, keys));
	Assert.throws(() => new HistoryChain("other", first), /is for doc/);
});

test.run();
