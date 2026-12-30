/// <reference types="./format.d.ts" />
import {
  FORMAT_VERSION,
  FormatError,
  MessageDecoder,
  MessageEncoder,
  decodeMessages,
  encodeMessages
} from "./_chunks/chunk-7Q2ZAXOD.js";
import "./_chunks/chunk-OPWXX2U5.js";

// src/internal/provenance.ts
var ALGORITHM = { name: "ECDSA", namedCurve: "P-256" };
var SIGNATURE = { name: "ECDSA", hash: "SHA-256" };
var HISTORY = "revise/history/1";
var CHECKPOINT = "revise/checkpoint/1";
var _count = /* @__PURE__ */ Symbol.for("HistoryChain._count");
var _time = /* @__PURE__ */ Symbol.for("HistoryChain._time");
var _pending = /* @__PURE__ */ Symbol.for("HistoryChain._pending");
var _last = /* @__PURE__ */ Symbol.for("HistoryChain._last");
var _advance = /* @__PURE__ */ Symbol.for("HistoryChain._advance");
var utf8 = new TextEncoder();
function concat(parts) {
  let size = 0;
  for (const part of parts) {
    size += part.length;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}
function u32(n) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, n);
  return bytes;
}
function u64(n) {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, Math.floor(n / 2 ** 32));
  view.setUint32(4, n % 2 ** 32);
  return bytes;
}
function text(s) {
  const bytes = utf8.encode(s);
  return concat([u32(bytes.length), bytes]);
}
async function sha256(parts) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat(parts)));
}
function equal(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
function signed({ document, count, time, hash }) {
  return concat([
    utf8.encode(CHECKPOINT),
    text(document),
    u64(count),
    u64(time),
    hash
  ]);
}
async function generateCheckpointKeys() {
  return crypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
}
async function verifySignature(checkpoint) {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      checkpoint.key.slice(),
      ALGORITHM,
      false,
      ["verify"]
    );
    return await crypto.subtle.verify(
      SIGNATURE,
      key,
      checkpoint.signature.slice(),
      signed(checkpoint)
    );
  } catch (err) {
    if (err instanceof DOMException) {
      return false;
    }
    throw err;
  }
}
var HistoryChain = class {
  document;
  /**
   * Given a checkpoint, the chain carries on from there, without the messages
   * it covers. It has to be one to trust, such as the keeper's own latest.
   */
  constructor(document, from) {
    if (from && from.document !== document) {
      throw new Error(`Checkpoint is for ${from.document}, not ${document}`);
    }
    this.document = document;
    this[_count] = from ? from.count : 0;
    this[_time] = from ? from.time : 0;
    this[_pending] = [];
    this[_last] = from ? Promise.resolve(from.hash.slice()) : sha256([utf8.encode(HISTORY), text(document)]);
  }
  /** How many messages the history has. */
  get count() {
    return this[_count];
  }
  /** Adds messages to the end of the history. */
  add(messages) {
    for (const { id, parents, edit, revert, time, author, source } of Symbol.iterator in messages ? messages : [messages]) {
      const bytes = encodeMessages({
        id,
        parents,
        edit,
        revert,
        time,
        author,
        source
      });
      this[_pending].push(u32(bytes.length), bytes);
      this[_count]++;
    }
  }
  /**
   * Signs the history as it stands, at the given time by the server's
   * clock. Messages added while this runs belong to the next checkpoint.
   *
   * The times of a history never go back. If the clock has, the checkpoint
   * has the time of the one before it, until the clock catches up.
   */
  async checkpoint(time, keys) {
    const { document, count } = this;
    time = this[_time] = Math.max(time, this[_time]);
    const hash = await this[_advance]();
    const unsigned = { document, count, time, hash };
    const [key, signature] = await Promise.all([
      crypto.subtle.exportKey("raw", keys.publicKey),
      crypto.subtle.sign(SIGNATURE, keys.privateKey, signed(unsigned))
    ]);
    return {
      ...unsigned,
      key: new Uint8Array(key),
      signature: new Uint8Array(signature)
    };
  }
  /**
   * Throws unless the checkpoint is signed, and covers exactly the history
   * added so far.
   */
  async verify(checkpoint) {
    if (checkpoint.document !== this.document) {
      throw new Error(
        `Checkpoint is for ${checkpoint.document}, not ${this.document}`
      );
    } else if (checkpoint.count !== this.count) {
      throw new Error(
        `Checkpoint covers ${checkpoint.count} messages, not ${this.count}`
      );
    } else if (!equal(await this[_advance](), checkpoint.hash)) {
      throw new Error(
        `The history does not match the checkpoint at ${checkpoint.count}`
      );
    } else if (!await verifySignature(checkpoint)) {
      throw new Error(`Bad signature at ${checkpoint.count}`);
    }
    this[_time] = Math.max(this[_time], checkpoint.time);
  }
  /** Hashes what has been added since the last call. */
  [_advance]() {
    const pending = this[_pending];
    this[_pending] = [];
    this[_last] = this[_last].then((hash) => sha256([hash, ...pending]));
    return this[_last];
  }
};
async function verifyHistory(bytes) {
  const found = [];
  const decoder = new MessageDecoder({
    onCheckpoint: (checkpoint, before) => found.push([checkpoint, before])
  });
  const messages = decoder.decode(bytes);
  if (decoder.buffered) {
    decodeMessages(bytes);
  }
  let chain;
  let time = 0;
  for (const [checkpoint, before] of found) {
    chain ??= new HistoryChain(checkpoint.document);
    if (checkpoint.count < chain.count || checkpoint.count > before) {
      throw new Error(
        `Checkpoint covers ${checkpoint.count} messages out of place`
      );
    } else if (checkpoint.time < time) {
      throw new Error(`Checkpoint at ${checkpoint.count} goes back in time`);
    }
    chain.add(messages.slice(chain.count, checkpoint.count));
    await chain.verify(checkpoint);
    time = checkpoint.time;
  }
  const covered = chain?.count ?? 0;
  chain?.add(messages.slice(covered));
  return {
    messages,
    checkpoints: found.map(([checkpoint]) => checkpoint),
    covered,
    chain
  };
}
export {
  FORMAT_VERSION,
  FormatError,
  HistoryChain,
  MessageDecoder,
  MessageEncoder,
  decodeMessages,
  encodeMessages,
  generateCheckpointKeys,
  verifyHistory,
  verifySignature
};
//# sourceMappingURL=format.js.map
