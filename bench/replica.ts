/**
 * Benchmarks for Replica. Run with `bun bench/replica.ts [scenario...]`.
 *
 * Each scenario simulates people typing: mostly single characters inserted at
 * a cursor which moves forward, with occasional deletions and jumps.
 */
import {Edit} from "../src/edit.js";
import {Replica} from "../src/replica.js";
import type {ReplicaMessage} from "../src/replica.js";

let seed = 1;
const rnd = () =>
	(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
const ri = (n: number) => Math.floor(rnd() * n);

/** A typist with a cursor in one replica's document. */
class Typist {
	cursor: number;
	readonly replica: Replica;

	constructor(replica: Replica) {
		this.cursor = 0;
		this.replica = replica;
	}

	next(): Edit {
		const value = this.replica.value;
		const length = value.length;
		if (rnd() < 0.02) {
			this.cursor = ri(length + 1);
		}

		this.cursor = Math.min(this.cursor, length);
		if (this.cursor > 0 && rnd() < 0.1) {
			this.cursor--;
			return new Edit([this.cursor, value[this.cursor], "", length]);
		}

		const char = "abcdefghij"[ri(10)];
		return new Edit([this.cursor++, "", char, length]);
	}

	type(): ReplicaMessage {
		return this.replica.edit(this.next());
	}
}

function time<T>(fn: () => T): [T, number] {
	const start = performance.now();
	const result = fn();
	return [result, performance.now() - start];
}

function fmt(ms: number): string {
	return ms < 1 ? `${(ms * 1000).toFixed(0)}µs` : `${ms.toFixed(1)}ms`;
}

const base = "The quick brown fox jumps over the lazy dog.\n".repeat(20);

const scenarios: Record<string, () => void> = {
	/** Three peers taking turns, every message delivered at once. */
	synced() {
		for (const n of [1000, 10000, 30000]) {
			const peers = ["a", "b", "c"].map((s) => new Replica(s, base));
			const typists = peers.map((p) => new Typist(p));
			const [, ms] = time(() => {
				for (let i = 0; i < n; i++) {
					const message = typists[i % 3].type();
					for (const peer of peers) {
						if (peer !== typists[i % 3].replica) peer.receive(message);
					}
				}
			});
			console.info(`synced n=${n}: ${fmt(ms)} total, ${fmt(ms / n)} per edit`);
		}
	},

	/** Two peers typing at once, each message delivered `lag` edits late. */
	lagged() {
		for (const lag of [1, 10, 50]) {
			for (const n of [2000, 10000]) {
				const a = new Replica("a", base);
				const b = new Replica("b", base);
				const ta = new Typist(a);
				const tb = new Typist(b);
				const toA: ReplicaMessage[] = [];
				const toB: ReplicaMessage[] = [];
				const [, ms] = time(() => {
					for (let i = 0; i < n; i++) {
						toB.push(ta.type());
						toA.push(tb.type());
						if (toA.length > lag) a.receive(toA.shift()!);
						if (toB.length > lag) b.receive(toB.shift()!);
					}
					for (const m of toA) a.receive(m);
					for (const m of toB) b.receive(m);
				});
				if (a.value !== b.value) throw new Error("diverged");
				console.info(
					`lagged lag=${lag} n=${n}: ${fmt(ms)} total, ${fmt(ms / (2 * n))} per edit`,
				);
			}
		}
	},

	/** A peer offline for `m` edits each side, then the exchange. */
	offline() {
		for (const m of [100, 300, 1000, 3000]) {
			const a = new Replica("a", base);
			const b = new Replica("b", base);
			const ta = new Typist(a);
			const tb = new Typist(b);
			const fromA: ReplicaMessage[] = [];
			const fromB: ReplicaMessage[] = [];
			for (let i = 0; i < m; i++) {
				fromA.push(ta.type());
				fromB.push(tb.type());
			}

			const [, msA] = time(() => {
				for (const message of fromB) a.receive(message);
			});
			const [, msB] = time(() => {
				for (const message of fromA) b.receive(message);
			});
			if (a.value !== b.value) throw new Error("diverged");
			console.info(
				`offline m=${m}: a receives ${fmt(msA)}, b receives ${fmt(msB)}`,
			);
		}
	},

	/** A long synced log, then one concurrent pair of edits. */
	longlog() {
		for (const n of [1000, 10000, 50000]) {
			const a = new Replica("a", base);
			const b = new Replica("b", base);
			const ta = new Typist(a);
			const tb = new Typist(b);
			for (let i = 0; i < n; i++) {
				b.receive(ta.type());
			}

			const x = ta.type();
			const y = tb.type();
			const [, ms] = time(() => {
				a.receive(y);
				b.receive(x);
			});
			if (a.value !== b.value) throw new Error("diverged");
			console.info(`longlog n=${n}: one concurrent pair ${fmt(ms)}`);
		}
	},

	/** Reverting an edit with `n` synced edits after it. */
	revert() {
		for (const n of [100, 1000, 10000]) {
			const a = new Replica("a", base);
			const ta = new Typist(a);
			const first = ta.type();
			for (let i = 0; i < n; i++) ta.type();
			const [, ms] = time(() => a.revert([first.id]));
			console.info(`revert after n=${n}: ${fmt(ms)}`);
		}
	},
};

const names = process.argv.slice(2);
for (const name of names.length ? names : Object.keys(scenarios)) {
	scenarios[name]();
}
