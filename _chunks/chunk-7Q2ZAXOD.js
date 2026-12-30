// src/internal/message.ts
import { Edit } from "../edit.js";
var TrimmedError = class extends Error {
  constructor([
    clock,
    site
  ], problem = "needs edits which this copy has trimmed") {
    super(`Edit ${clock}@${site} ${problem}`);
    this.name = "TrimmedError";
  }
};
function clockIn(version, site) {
  return Object.hasOwn(version, site) ? version[site] : 0;
}
function compareIds(a, b) {
  return a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
}
function checkClock({ id: [clock], parents }) {
  let highest = 0;
  for (const [parent] of parents) {
    highest = Math.max(highest, parent);
  }
  if (clock !== highest + 1 || !Number.isSafeInteger(clock)) {
    throw new Error(
      `Message has clock ${clock}, but its parents make it ${highest + 1}`
    );
  }
}
function isId(id) {
  return Array.isArray(id) && id.length === 2 && Number.isSafeInteger(id[0]) && id[0] > 0 && typeof id[1] === "string";
}
function checkMessage(message) {
  const { id, parents, edit, revert } = message;
  if (!isId(id) || !Array.isArray(parents) || !parents.every(isId) || !edit === !revert || // An edit can only revert those before it.
  revert && !(Array.isArray(revert) && revert.every((target) => isId(target) && target[0] < id[0]))) {
    throw new TypeError(`Bad message: ${JSON.stringify(message)}`);
  }
  checkClock(message);
  if (edit) {
    const { parts } = new Edit(edit);
    if (!parts.every((part) => typeof part === "string" || Number.isSafeInteger(part))) {
      throw new TypeError(`Bad message: ${JSON.stringify(message)}`);
    }
  }
}
function checkPresence(presence) {
  const { id, seq, parents, selection, author } = presence;
  const isIndex = (n) => Number.isSafeInteger(n) && n >= 0;
  if (typeof id !== "string" || !isIndex(seq) || !Array.isArray(parents) || author !== void 0 && typeof author !== "string" || selection !== null && !(selection && isIndex(selection.start) && isIndex(selection.end) && selection.start <= selection.end && ["forward", "backward", "none"].includes(selection.direction))) {
    throw new TypeError(`Bad presence: ${JSON.stringify(presence)}`);
  }
}

// src/internal/codec.ts
import { Edit as Edit2 } from "../edit.js";
var FORMAT_VERSION = 1;
var SIGNATURE = Uint8Array.of(
  237,
  69,
  68,
  73,
  84,
  83,
  13,
  10,
  0,
  10
);
var FormatError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "FormatError";
  }
};
var _context = /* @__PURE__ */ Symbol.for("MessageEncoder._context");
var _started = /* @__PURE__ */ Symbol.for("MessageEncoder._started");
var _pending = /* @__PURE__ */ Symbol.for("MessageDecoder._pending");
var _failed = /* @__PURE__ */ Symbol.for("MessageDecoder._failed");
var _count = /* @__PURE__ */ Symbol.for("MessageDecoder._count");
var _onCheckpoint = /* @__PURE__ */ Symbol.for("MessageDecoder._onCheckpoint");
var _onPresence = /* @__PURE__ */ Symbol.for("MessageDecoder._onPresence");
var TRUNCATED = new FormatError("Truncated");
var TYPED = 128;
var ERASED = 64;
var RECORD = 96;
var KIND = 224;
var REVERT = 1;
var SITE = 2;
var OWN = 4;
var AT = 8;
var LENGTH = 16;
var SPARE = 32;
var TIME = 0;
var AUTHOR = 1;
var PRESENCE = 3;
var SOURCE = 4;
var CHECKPOINT = 5;
var MAX_TYPED = 128;
var MAX_ERASED = 32;
var Context = class {
  copies;
  names;
  previous;
  time;
  constructor() {
    this.copies = /* @__PURE__ */ new Map();
    this.names = [];
    this.previous = void 0;
    this.time = void 0;
  }
  add(site) {
    const copy = {
      index: this.names.length,
      clock: 0,
      named: 0,
      caret: void 0,
      length: void 0,
      author: void 0,
      source: void 0
    };
    this.copies.set(site, copy);
    this.names.push(site);
    return copy;
  }
  /** Forgets the copies named after the first `count`. */
  truncate(count) {
    for (const site of this.names.splice(count)) {
      this.copies.delete(site);
    }
  }
  name([clock, site]) {
    const copy = this.copies.get(site);
    copy.named = Math.max(copy.named, clock);
  }
  /** Takes in a message, once it is encoded or decoded whole. */
  record(message) {
    const [clock, site] = message.id;
    const copy = this.copies.get(site);
    copy.clock = clock;
    this.name(message.id);
    for (const id of message.parents) {
      this.name(id);
    }
    for (const id of message.revert ?? []) {
      this.name(id);
    }
    const parts = message.edit;
    if (parts) {
      let shift = 0;
      for (let i = 0; i < parts.length - 1; i += 3) {
        const deleted = parts[i + 1].length;
        const inserted = parts[i + 2].length;
        copy.caret = parts[i] + shift + inserted;
        shift += inserted - deleted;
      }
      copy.length = parts[parts.length - 1] + shift;
    } else {
      copy.caret = void 0;
      copy.length = void 0;
    }
    this.previous = site;
  }
  /** Copies what can change, to put back if encoding fails. */
  save() {
    const count = this.names.length;
    const copies = Array.from(this.copies.values(), (copy) => ({ ...copy }));
    const { previous, time } = this;
    return () => {
      this.truncate(count);
      for (const copy of copies) {
        Object.assign(this.copies.get(this.names[copy.index]), copy);
      }
      this.previous = previous;
      this.time = time;
    };
  }
};
var Writer = class {
  buffer;
  size;
  constructor() {
    this.buffer = new Uint8Array(64);
    this.size = 0;
  }
  reserve(count) {
    if (this.size + count > this.buffer.length) {
      const next = new Uint8Array(
        Math.max(this.buffer.length * 2, this.size + count)
      );
      next.set(this.buffer.subarray(0, this.size));
      this.buffer = next;
    }
  }
  byte(b) {
    this.reserve(1);
    this.buffer[this.size++] = b;
  }
  bytes(b) {
    this.reserve(b.length);
    this.buffer.set(b, this.size);
    this.size += b.length;
  }
  uint(n) {
    if (!Number.isSafeInteger(n) || n < 0) {
      throw new RangeError(`Cannot encode ${n}`);
    }
    while (n >= 128) {
      this.byte(n % 128 | 128);
      n = Math.floor(n / 128);
    }
    this.byte(n);
  }
  int(n) {
    if (!Number.isSafeInteger(n)) {
      throw new RangeError(`Cannot encode ${n}`);
    }
    const sign = n < 0 ? 64 : 0;
    const m = Math.abs(n);
    if (m < 64) {
      this.byte(sign | m);
    } else {
      this.byte(128 | sign | m % 64);
      this.uint(Math.floor(m / 64));
    }
  }
  text(s) {
    this.blob(wtf8(s));
  }
  /** Bytes, after their length. */
  blob(b) {
    this.uint(b.length);
    this.bytes(b);
  }
};
var Reader = class {
  bytes;
  at;
  constructor(bytes, at = 0) {
    this.bytes = bytes;
    this.at = at;
  }
  get done() {
    return this.at >= this.bytes.length;
  }
  byte() {
    if (this.at >= this.bytes.length) {
      throw TRUNCATED;
    }
    return this.bytes[this.at++];
  }
  take(count) {
    if (this.at + count > this.bytes.length) {
      throw TRUNCATED;
    }
    return this.bytes.subarray(this.at, this.at += count);
  }
  uint() {
    let n = 0;
    let scale = 1;
    for (let k = 0; ; k++) {
      if (k === 8) {
        throw new FormatError("Number too long");
      }
      const b = this.byte();
      n += (b & 127) * scale;
      if (!(b & 128)) {
        break;
      }
      scale *= 128;
    }
    if (!Number.isSafeInteger(n)) {
      throw new FormatError("Number too large");
    }
    return n;
  }
  int() {
    const b = this.byte();
    let m = b & 63;
    if (b & 128) {
      const rest = this.uint();
      if (rest > (Number.MAX_SAFE_INTEGER - m) / 64) {
        throw new FormatError("Number too large");
      }
      m += rest * 64;
    }
    return b & 64 ? -m : m;
  }
  text() {
    return unwtf8(this.take(this.uint()));
  }
  blob() {
    return this.take(this.uint()).slice();
  }
};
var encoder = new TextEncoder();
var strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function wtf8(s) {
  if (s.isWellFormed()) {
    return encoder.encode(s);
  }
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 55296 && c < 56320 && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 56320 && d < 57344) {
        c = 65536 + (c - 55296 << 10) + (d - 56320);
        i++;
      }
    }
    if (c < 128) {
      out.push(c);
    } else if (c < 2048) {
      out.push(192 | c >> 6, 128 | c & 63);
    } else if (c < 65536) {
      out.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
    } else {
      out.push(
        240 | c >> 18,
        128 | c >> 12 & 63,
        128 | c >> 6 & 63,
        128 | c & 63
      );
    }
  }
  return Uint8Array.from(out);
}
var MINIMUM = [0, 128, 2048, 65536];
function unwtf8(b) {
  try {
    return strict.decode(b);
  } catch (err) {
    if (!(err instanceof TypeError)) {
      throw err;
    }
  }
  let s = "";
  let high = false;
  for (let i = 0; i < b.length; ) {
    const x = b[i];
    const need = x < 128 ? 0 : x >= 194 && x < 224 ? 1 : x >= 224 && x < 240 ? 2 : x >= 240 && x < 245 ? 3 : -1;
    if (need < 0 || i + need >= b.length) {
      throw new FormatError("Bad text");
    }
    let c = need === 0 ? x : x & 63 >> need;
    for (let k = 1; k <= need; k++) {
      const y = b[i + k];
      if ((y & 192) !== 128) {
        throw new FormatError("Bad text");
      }
      c = c << 6 | y & 63;
    }
    if (c < MINIMUM[need] || c > 1114111) {
      throw new FormatError("Bad text");
    }
    const low = c >= 56320 && c < 57344;
    if (low && high) {
      throw new FormatError("Bad text");
    }
    high = c >= 55296 && c < 56320;
    s += String.fromCodePoint(c);
    i += need + 1;
  }
  return s;
}
function checkEdit(parts) {
  try {
    new Edit2(parts);
  } catch (err) {
    throw new FormatError(`Bad edit: ${err.message}`);
  }
}
function writeCopy(w, context, site, aside = false) {
  const copy = context.copies.get(site);
  if (copy) {
    w.uint(copy.index + 1);
  } else {
    w.uint(0);
    w.text(site);
    if (!aside) {
      context.add(site);
    }
  }
}
function readCopy(r, context, aside = false) {
  const k = r.uint();
  if (k === 0) {
    const site = r.text();
    if (context.copies.has(site)) {
      throw new FormatError("Copy named twice");
    }
    if (!aside) {
      context.add(site);
    }
    return site;
  } else if (k > context.names.length) {
    throw new FormatError("No such copy");
  }
  return context.names[k - 1];
}
function checkIds(ids) {
  for (const [clock, site] of ids) {
    if (!Number.isSafeInteger(clock) || clock < 1 || typeof site !== "string") {
      throw new TypeError(`Bad id: ${JSON.stringify([clock, site])}`);
    }
  }
}
function writeIds(w, context, ids, aside = false) {
  const runs = [];
  for (const id of ids) {
    const last = runs[runs.length - 1];
    if (last && last[0][1] === id[1] && last[0][0] + last[1] === id[0]) {
      last[1]++;
    } else {
      runs.push([id, 1]);
    }
  }
  w.uint(runs.length);
  for (const [[start, site], count] of runs) {
    writeCopy(w, context, site, aside);
    w.int((context.copies.get(site)?.named ?? 0) - start);
    w.uint(count - 1);
  }
}
function readIds(r, context, aside = false) {
  const ids = [];
  for (let runs = r.uint(); runs > 0; runs--) {
    const site = readCopy(r, context, aside);
    const start = (context.copies.get(site)?.named ?? 0) - r.int();
    const count = r.uint() + 1;
    if (start < 1 || !Number.isSafeInteger(start + count - 1)) {
      throw new FormatError("Bad id");
    }
    for (let k = 0; k < count; k++) {
      ids.push([start + k, site]);
    }
  }
  return ids;
}
function writeRecord(w, kind, payload) {
  w.byte(RECORD | kind);
  w.uint(payload.size);
  w.bytes(payload.buffer.subarray(0, payload.size));
}
function writeCopyText(w, context, kind, site, text) {
  const payload = new Writer();
  writeCopy(payload, context, site);
  if (text !== void 0) {
    payload.text(text);
  }
  writeRecord(w, kind, payload);
}
function writeCheckpoint(w, checkpoint) {
  const { document, count, time, hash, key, signature } = checkpoint;
  const payload = new Writer();
  payload.text(document);
  payload.uint(count);
  payload.uint(time);
  payload.blob(hash);
  payload.blob(key);
  payload.blob(signature);
  writeRecord(w, CHECKPOINT, payload);
}
var DIRECTIONS = ["none", "forward", "backward"];
function writePresence(w, context, presence) {
  checkPresence(presence);
  const { id, seq, parents, selection, author } = presence;
  checkIds(parents);
  const payload = new Writer();
  writeCopy(payload, context, id, true);
  payload.uint(seq);
  writeIds(payload, context, parents, true);
  if (selection) {
    payload.uint(DIRECTIONS.indexOf(selection.direction) + 1);
    payload.uint(selection.start);
    payload.uint(selection.end - selection.start);
  } else {
    payload.uint(0);
  }
  if (author !== void 0) {
    payload.text(author);
  }
  writeRecord(w, PRESENCE, payload);
}
function readPresence(r, context) {
  const id = readCopy(r, context, true);
  const seq = r.uint();
  const parents = readIds(r, context, true);
  const kind = r.uint();
  if (kind > DIRECTIONS.length) {
    throw new FormatError("Bad direction");
  }
  let selection = null;
  if (kind > 0) {
    const start = r.uint();
    const end = start + r.uint();
    if (!Number.isSafeInteger(end)) {
      throw new FormatError("Number too large");
    }
    selection = { start, end, direction: DIRECTIONS[kind - 1] };
  }
  const presence = { id, seq, parents, selection };
  if (!r.done) {
    presence.author = r.text();
  }
  return presence;
}
function isOnly(ids, clock, site) {
  return ids.length === 1 && ids[0][0] === clock && ids[0][1] === site;
}
function writeMessage(w, context, message) {
  const { id: [, site], parents, edit: parts, revert, time, author, source } = message;
  if (revert ? parts : !parts) {
    throw new TypeError("A message has either an edit or a revert");
  } else if (parts) {
    new Edit2(parts);
  } else {
    checkIds(revert);
  }
  checkIds([message.id, ...parents]);
  checkClock(message);
  if (time !== void 0 && (!Number.isSafeInteger(time) || time < 0)) {
    throw new TypeError(`Bad time: ${time}`);
  } else if (author !== void 0 && typeof author !== "string") {
    throw new TypeError(`Bad author: ${author}`);
  } else if (source !== void 0 && typeof source !== "string") {
    throw new TypeError(`Bad source: ${source}`);
  }
  if (author !== context.copies.get(site)?.author) {
    writeCopyText(w, context, AUTHOR, site, author);
    context.copies.get(site).author = author;
  }
  if (source !== context.copies.get(site)?.source) {
    writeCopyText(w, context, SOURCE, site, source);
    context.copies.get(site).source = source;
  }
  if (time !== context.time) {
    const payload = new Writer();
    if (time !== void 0) {
      if (context.time === void 0) {
        payload.uint(time);
      } else {
        payload.int(time - context.time);
      }
    }
    writeRecord(w, TIME, payload);
    context.time = time;
  }
  const copy = context.copies.get(site);
  const same = context.previous === site;
  const own = !!copy && copy.clock > 0 && isOnly(parents, copy.clock, site);
  if (same && own && parts && parts.length === 4 && copy.caret !== void 0 && parts[3] === copy.length) {
    const [position, deleted, inserted] = parts;
    if (!deleted && inserted && position === copy.caret) {
      const b = wtf8(inserted);
      if (b.length <= MAX_TYPED) {
        w.byte(TYPED | b.length - 1);
        w.bytes(b);
        context.record(message);
        return;
      }
    } else if (deleted && !inserted && position + deleted.length === copy.caret) {
      const b = wtf8(deleted);
      if (b.length <= MAX_ERASED) {
        w.byte(ERASED | b.length - 1);
        w.bytes(b);
        context.record(message);
        return;
      }
    }
  }
  let header = (revert ? REVERT : 0) | (same ? SITE : 0) | (own ? OWN : 0);
  if (parts) {
    if (parts.length > 1 && copy?.caret === parts[0]) {
      header |= AT;
    }
    if (copy?.length !== void 0 && copy.length === parts[parts.length - 1]) {
      header |= LENGTH;
    }
  }
  w.byte(header);
  if (!same) {
    writeCopy(w, context, site);
  }
  if (!own) {
    writeIds(w, context, parents);
  }
  if (revert) {
    writeIds(w, context, revert);
  } else {
    w.uint((parts.length - 1) / 3);
    let end = 0;
    for (let i = 0; i < parts.length - 1; i += 3) {
      const position = parts[i];
      const deleted = parts[i + 1];
      if (i > 0) {
        w.uint(position - end - 1);
      } else if (!(header & AT)) {
        if (copy?.caret === void 0) {
          w.uint(position);
        } else {
          w.int(position - copy.caret);
        }
      }
      w.text(deleted);
      w.text(parts[i + 2]);
      end = position + deleted.length;
    }
    const length = parts[parts.length - 1];
    if (!(header & LENGTH)) {
      if (copy?.length === void 0) {
        w.uint(length - end);
      } else {
        w.int(length - copy.length);
      }
    }
  }
  context.record(message);
}
function readRecord(r, context, kind) {
  const payload = new Reader(r.take(r.uint()));
  try {
    switch (kind) {
      case TIME: {
        let time;
        if (!payload.done) {
          time = context.time === void 0 ? payload.uint() : context.time + payload.int();
          if (time < 0) {
            throw new FormatError("Bad time");
          }
        }
        if (!payload.done) {
          throw new FormatError("Bad record");
        }
        context.time = time;
        break;
      }
      case AUTHOR:
      case SOURCE: {
        const site = readCopy(payload, context);
        const text = payload.done ? void 0 : payload.text();
        if (!payload.done) {
          throw new FormatError("Bad record");
        }
        context.copies.get(site)[kind === AUTHOR ? "author" : "source"] = text;
        break;
      }
      case CHECKPOINT: {
        const checkpoint = {
          document: payload.text(),
          count: payload.uint(),
          time: payload.uint(),
          hash: payload.blob(),
          key: payload.blob(),
          signature: payload.blob()
        };
        if (!payload.done) {
          throw new FormatError("Bad record");
        }
        return checkpoint;
      }
      case PRESENCE: {
        const presence = readPresence(payload, context);
        if (!payload.done) {
          throw new FormatError("Bad record");
        }
        return presence;
      }
    }
  } catch (err) {
    throw err === TRUNCATED ? new FormatError("Bad record") : err;
  }
  return void 0;
}
function readItem(r, context) {
  const header = r.byte();
  let message;
  if (header & TYPED || (header & KIND) === ERASED) {
    const site2 = context.previous;
    const copy = site2 === void 0 ? void 0 : context.copies.get(site2);
    if (!copy || copy.clock === 0 || copy.caret === void 0 || copy.length === void 0) {
      throw new FormatError("No keystroke to follow");
    }
    const typed = !!(header & TYPED);
    const text = unwtf8(r.take((header & (typed ? 127 : 31)) + 1));
    const parts = typed ? [copy.caret, "", text, copy.length] : [copy.caret - text.length, text, "", copy.length];
    checkEdit(parts);
    message = {
      id: [copy.clock + 1, site2],
      parents: [[copy.clock, site2]],
      edit: parts
    };
  } else if ((header & KIND) === RECORD) {
    return readRecord(r, context, header & 31);
  } else {
    message = readGeneral(r, context, header);
  }
  const site = message.id[1];
  if (context.time !== void 0) {
    message.time = context.time;
  }
  const { author, source } = context.copies.get(site);
  if (author !== void 0) {
    message.author = author;
  }
  if (source !== void 0) {
    message.source = source;
  }
  context.record(message);
  return message;
}
function readGeneral(r, context, header) {
  const isRevert = !!(header & REVERT);
  if (header & SPARE || isRevert && header & (AT | LENGTH)) {
    throw new FormatError("Bad header");
  }
  let site;
  if (header & SITE) {
    if (context.previous === void 0) {
      throw new FormatError("No previous copy");
    }
    site = context.previous;
  } else {
    site = readCopy(r, context);
  }
  const copy = context.copies.get(site);
  if (header & OWN && copy.clock === 0) {
    throw new FormatError("No last message");
  }
  const parents = header & OWN ? [[copy.clock, site]] : readIds(r, context);
  let clock = 1;
  for (const [parent] of parents) {
    clock = Math.max(clock, parent + 1);
  }
  if (!Number.isSafeInteger(clock)) {
    throw new FormatError("Bad clock");
  }
  const message = { id: [clock, site], parents };
  if (isRevert) {
    message.revert = readIds(r, context);
    return message;
  }
  const parts = [];
  const count = r.uint();
  if (header & AT && (count === 0 || copy.caret === void 0)) {
    throw new FormatError("Bad header");
  } else if (header & LENGTH && copy.length === void 0) {
    throw new FormatError("Bad header");
  }
  let end = 0;
  for (let i = 0; i < count; i++) {
    const position = i > 0 ? end + 1 + r.uint() : header & AT ? copy.caret : copy.caret === void 0 ? r.uint() : copy.caret + r.int();
    const deleted = r.text();
    parts.push(position, deleted, r.text());
    end = position + deleted.length;
  }
  parts.push(
    header & LENGTH ? copy.length : copy.length === void 0 ? end + r.uint() : copy.length + r.int()
  );
  checkEdit(parts);
  message.edit = parts;
  return message;
}
var MessageEncoder = class {
  constructor() {
    this[_context] = new Context();
    this[_started] = false;
  }
  /**
   * The bytes a file starts with, such as `essay.md.edits`: a signature which
   * tells what it is, and the version. Call it before anything else, and only
   * for a file. Throws if the stream has started.
   */
  encodeHeader() {
    if (this[_started]) {
      throw new Error("The header must come first");
    }
    this[_started] = true;
    return Uint8Array.of(...SIGNATURE, FORMAT_VERSION);
  }
  /**
   * The bytes for the given messages, which follow those of the calls before.
   * If a message cannot be encoded, this throws, and the stream stays as it
   * was before the call.
   */
  encode(messages) {
    const w = new Writer();
    const context = this[_context];
    const restore = context.save();
    try {
      if (!this[_started]) {
        w.byte(FORMAT_VERSION);
      }
      for (const message of Symbol.iterator in messages ? messages : [messages]) {
        writeMessage(w, context, message);
      }
    } catch (err) {
      restore();
      throw err;
    }
    this[_started] = true;
    return w.buffer.slice(0, w.size);
  }
  /**
   * The bytes for a checkpoint, which follow those of the calls before. It
   * belongs after the messages it covers.
   */
  encodeCheckpoint(checkpoint) {
    const w = new Writer();
    if (!this[_started]) {
      w.byte(FORMAT_VERSION);
    }
    writeCheckpoint(w, checkpoint);
    this[_started] = true;
    return w.buffer.slice(0, w.size);
  }
  /**
   * The bytes for a presence, which follow those of the calls before. For a
   * connection, not for a history to keep.
   */
  encodePresence(presence) {
    const w = new Writer();
    if (!this[_started]) {
      w.byte(FORMAT_VERSION);
    }
    writePresence(w, this[_context], presence);
    this[_started] = true;
    return w.buffer.slice(0, w.size);
  }
};
var MessageDecoder = class {
  constructor(options) {
    this[_context] = new Context();
    this[_started] = false;
    this[_pending] = new Uint8Array(0);
    this[_failed] = false;
    this[_count] = 0;
    this[_onCheckpoint] = options?.onCheckpoint;
    this[_onPresence] = options?.onPresence;
  }
  /** How many bytes the decoder holds of an item it has not finished. */
  get buffered() {
    return this[_pending].length;
  }
  /**
   * The messages which the given bytes complete. Throws a FormatError for
   * bytes which are not a valid stream, after which the decoder cannot go on.
   */
  decode(bytes) {
    if (this[_failed]) {
      throw new FormatError("The stream had an error");
    }
    const pending = this[_pending];
    let input = bytes;
    if (pending.length) {
      input = new Uint8Array(pending.length + bytes.length);
      input.set(pending);
      input.set(bytes, pending.length);
    }
    const r = new Reader(input);
    const messages = [];
    if (!this[_started] && input[0] === SIGNATURE[0]) {
      const length = Math.min(input.length, SIGNATURE.length);
      for (let i = 0; i < length; i++) {
        if (input[i] !== SIGNATURE[i]) {
          this[_failed] = true;
          throw new FormatError("Damaged signature");
        }
      }
      if (input.length <= SIGNATURE.length) {
        this[_pending] = input.slice();
        return [];
      }
      r.at = SIGNATURE.length;
    }
    if (!this[_started] && !r.done) {
      const version = r.byte();
      if (version !== FORMAT_VERSION) {
        this[_failed] = true;
        throw new FormatError(`Unknown version ${version}`);
      }
      this[_started] = true;
    }
    const context = this[_context];
    while (!r.done) {
      const at = r.at;
      const count = context.names.length;
      try {
        const item = readItem(r, context);
        if (item && "signature" in item) {
          this[_onCheckpoint]?.(item, this[_count]);
        } else if (item && "seq" in item) {
          this[_onPresence]?.(item);
        } else if (item) {
          messages.push(item);
          this[_count]++;
        }
      } catch (err) {
        if (err !== TRUNCATED) {
          this[_failed] = true;
          throw err;
        }
        context.truncate(count);
        r.at = at;
        break;
      }
    }
    this[_pending] = input.slice(r.at);
    return messages;
  }
};
function encodeMessages(messages) {
  return new MessageEncoder().encode(messages);
}
function decodeMessages(bytes) {
  const decoder = new MessageDecoder();
  const messages = decoder.decode(bytes);
  if (decoder.buffered || !bytes.length) {
    throw new FormatError("Truncated");
  }
  return messages;
}

export {
  TrimmedError,
  clockIn,
  compareIds,
  checkMessage,
  checkPresence,
  FORMAT_VERSION,
  FormatError,
  MessageEncoder,
  MessageDecoder,
  encodeMessages,
  decodeMessages
};
//# sourceMappingURL=chunk-7Q2ZAXOD.js.map
