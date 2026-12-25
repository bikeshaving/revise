/**
 * What the server keeps, in SQLite through ZenDB. For each document:
 *
 * - every edit, in the order the server got them, kept for good. Each is a
 *   stream of the binary format on its own, so that any can be read without
 *   the ones before it;
 * - the checkpoints which sign that history;
 * - the latest snapshot, which only saves replaying the history, and can be
 *   deleted at any time.
 *
 * Edits are the truth. The rest follows from them.
 */
import {Database, table, z} from "@b9g/zen";
import BunDriver from "@b9g/zen/bun";

import {
	decodeMessages,
	encodeMessages,
	generateCheckpointKeys,
	MessageDecoder,
	MessageEncoder,
} from "../../src/format.ts";
import type {Checkpoint} from "../../src/format.ts";
import type {
	StateMessage,
	StateSnapshot,
	StateVersion,
} from "../../src/state.ts";

const bytes = () => z.instanceof(Uint8Array).db.type("BLOB");

const Edits = table(
	"edits",
	{
		/** The document and the position, as one key. */
		key: z.string().db.primary(),
		document: z.string(),

		/** The edit's place in the history, from 1. */
		position: z.number().int(),

		/** The edit's id: which copy made it, and its clock. */
		site: z.string(),
		clock: z.number().int(),
		message: bytes(),
	},
	{unique: [["document", "position"], ["document", "site", "clock"]]},
);

const Checkpoints = table(
	"checkpoints",
	{
		key: z.string().db.primary(),
		document: z.string(),

		/** How many edits it covers. */
		count: z.number().int(),
		checkpoint: bytes(),
	},
	{unique: [["document", "count"]]},
);

const Snapshots = table("snapshots", {
	document: z.string().db.primary(),

	/** How many edits it has in it. */
	count: z.number().int(),
	snapshot: z.string(),
});

/**
 * The key which signs checkpoints. A server which matters would keep it
 * somewhere safer than beside what it signs.
 */
const Keys = table("keys", {
	name: z.string().db.primary(),
	privateKey: z.string(),
	publicKey: z.string(),
});

/** How many edits to read at a time. */
const PAGE = 1000;

const ALGORITHM = {name: "ECDSA", namedCurve: "P-256"};

/** An edit as it is kept, with its place in the history. */
export interface StoredEdit {
	position: number;
	message: StateMessage;
}

function readCheckpoint(stream: Uint8Array): Checkpoint {
	let found: Checkpoint | undefined;
	new MessageDecoder({
		onCheckpoint: (checkpoint) => (found = checkpoint),
	}).decode(stream);
	return found!;
}

export class Store {
	readonly db: Database;

	constructor(db: Database) {
		this.db = db;
	}

	/** Opens the database at `path`, which is made if it is not there. */
	static async open(path: string): Promise<Store> {
		const db = new Database(new BunDriver(`sqlite://${path}`));
		db.addEventListener("upgradeneeded", (event) => {
			event.waitUntil(
				(async () => {
					await db.ensureTable(Edits);
					await db.ensureTable(Checkpoints);
					await db.ensureTable(Snapshots);
					await db.ensureTable(Keys);
				})(),
			);
		});
		await db.open(1);
		// Keep each commit through a power cut, not only through a crash.
		await db.exec`PRAGMA synchronous = FULL`;
		await db.exec`PRAGMA fullfsync = ON`;
		return new Store(db);
	}

	/** The key which signs checkpoints, made the first time. */
	async keys(): Promise<CryptoKeyPair> {
		const saved = await this.db.get(Keys, "checkpoints");
		if (saved) {
			const load = (key: string, usage: KeyUsage) =>
				crypto.subtle.importKey("jwk", JSON.parse(key), ALGORITHM, true, [
					usage,
				]);
			return {
				privateKey: await load(saved.privateKey, "sign"),
				publicKey: await load(saved.publicKey, "verify"),
			};
		}

		const keys = await generateCheckpointKeys();
		const save = async (key: CryptoKey) =>
			JSON.stringify(await crypto.subtle.exportKey("jwk", key));
		await this.db.insert(Keys, {
			name: "checkpoints",
			privateKey: await save(keys.privateKey),
			publicKey: await save(keys.publicKey),
		});
		return keys;
	}

	/**
	 * Adds edits to the end of a document's history, all or none, the first at
	 * `position`. They are on the disk once this resolves.
	 */
	async addEdits(
		document: string,
		position: number,
		messages: StateMessage[],
	): Promise<void> {
		const rows = messages.map((message, i) => ({
			key: `${document}/${position + i}`,
			document,
			position: position + i,
			site: message.id[1],
			clock: message.id[0],
			message: encodeMessages(message),
		}));
		await this.db.transaction(async (tx) => {
			for (let i = 0; i < rows.length; i += 100) {
				await tx.insert(Edits, rows.slice(i, i + 100));
			}
		});
	}

	/** A document's edits after the first `count`, in order, a page at a time. */
	async *editsAfter(
		document: string,
		count: number,
	): AsyncGenerator<StoredEdit[]> {
		for (;;) {
			const rows = await this.db.all(Edits)`
				WHERE ${Edits.cols.document} = ${document}
				AND ${Edits.cols.position} > ${count}
				ORDER BY ${Edits.cols.position} LIMIT ${PAGE}
			`;
			if (rows.length) {
				yield rows.map(({position, message}) => ({
					position,
					message: decodeMessages(message)[0],
				}));
				count = rows[rows.length - 1].position;
			}

			if (rows.length < PAGE) {
				return;
			}
		}
	}

	/** The edits which `current` includes and `version` does not, in order. */
	async editsSince(
		document: string,
		version: StateVersion,
		current: StateVersion,
	): Promise<StateMessage[]> {
		const missed: StoredEdit[] = [];
		for (const site in current) {
			const clock = version[site] ?? 0;
			if (clock < current[site]) {
				const rows = await this.db.all(Edits)`
					WHERE ${Edits.cols.document} = ${document}
					AND ${Edits.cols.site} = ${site}
					AND ${Edits.cols.clock} > ${clock}
				`;
				for (const {position, message} of rows) {
					missed.push({position, message: decodeMessages(message)[0]});
				}
			}
		}

		missed.sort((a, b) => a.position - b.position);
		return missed.map(({message}) => message);
	}

	async addCheckpoint(checkpoint: Checkpoint): Promise<void> {
		const {document, count} = checkpoint;
		await this.db.insert(Checkpoints, {
			key: `${document}/${count}`,
			document,
			count,
			checkpoint: new MessageEncoder().encodeCheckpoint(checkpoint),
		});
	}

	async lastCheckpoint(document: string): Promise<Checkpoint | undefined> {
		const row = await this.db.get(Checkpoints)`
			WHERE ${Checkpoints.cols.document} = ${document}
			ORDER BY ${Checkpoints.cols.count} DESC LIMIT 1
		`;
		return row ? readCheckpoint(row.checkpoint) : undefined;
	}

	async saveSnapshot(
		document: string,
		count: number,
		snapshot: StateSnapshot,
	): Promise<void> {
		await this.db.transaction(async (tx) => {
			await tx.delete(Snapshots, document);
			await tx.insert(Snapshots, {
				document,
				count,
				snapshot: JSON.stringify(snapshot),
			});
		});
	}

	async loadSnapshot(
		document: string,
	): Promise<{count: number; snapshot: StateSnapshot} | undefined> {
		const row = await this.db.get(Snapshots, document);
		const snapshot: StateSnapshot | undefined = row && JSON.parse(row.snapshot);
		// One from before snapshots had heads is no use, and no loss.
		return row && snapshot?.heads ? {count: row.count, snapshot} : undefined;
	}

	/**
	 * A document's whole history as a file, with its checkpoints, each
	 * right after the edits it covers.
	 */
	async *history(document: string): AsyncGenerator<Uint8Array> {
		const rows = await this.db.all(Checkpoints)`
			WHERE ${Checkpoints.cols.document} = ${document}
			ORDER BY ${Checkpoints.cols.count}
		`;
		const encoder = new MessageEncoder({file: true});
		// The signature and version, even of a history with no edits.
		yield encoder.encode([]);
		for await (const edits of this.editsAfter(document, 0)) {
			for (const {position, message} of edits) {
				yield encoder.encode(message);
				while (rows.length && rows[0].count <= position) {
					yield encoder.encodeCheckpoint(
						readCheckpoint(rows.shift()!.checkpoint),
					);
				}
			}
		}
	}
}
