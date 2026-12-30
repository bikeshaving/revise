"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/state.ts
var state_exports = {};
__export(state_exports, {
  EditableState: () => EditableState,
  Keyer: () => Keyer,
  TrimmedError: () => TrimmedError,
  mapSelection: () => mapSelection,
  selectionRangeFromEdit: () => selectionRangeFromEdit
});
module.exports = __toCommonJS(state_exports);
var import_edit5 = require("./edit.cjs");

// src/internal/history.ts
var import_edit = require("./edit.cjs");
var _join = /* @__PURE__ */ Symbol.for("EditHistory._join");
function compact(edit) {
  return new import_edit.Edit(JSON.parse(JSON.stringify(edit.parts)));
}
function isNoop(edit) {
  const operations = edit.operations();
  return operations.length === 1 && operations[0].type === "retain";
}
function isComplex(edit) {
  let count = 0;
  for (const op of edit.operations()) {
    if (op.type !== "retain") {
      count++;
      if (count > 1) {
        return true;
      }
    }
  }
  return false;
}
var HistoryGroup = class {
  /** The first of the step's edits, which names it from then on. */
  id;
  /**
   * The ids, as runs of `count` from one copy whose clocks go up by one, as
   * those of typing do. An id for each keystroke would take far more memory
   * than the packed log does.
   */
  runs;
  /** How many of the ids are the step's own edits, before any undo. */
  edits;
  /**
   * The change which last did, undid or redid the step: at first its own
   * edits composed, which also decides what joins it. Null if it is not
   * known, as for a step restored without it.
   */
  edit;
  /**
   * A count of the changes from outside the history, such as remote edits,
   * when the step last changed. While it holds, the document is as `edit`
   * left it, once the steps after this one are undone, so the inverse of
   * `edit` is exactly what undoing or redoing the step changes.
   */
  mark;
  /**
   * Whether undo or redo passed over the step, which had nothing left to
   * take back, such as text which someone else had since deleted. It is
   * where it was, so the next step the other way moves it back unchanged.
   */
  skipped;
  constructor(ids, { id = ids[0], edits = ids.length, edit, mark, skipped = false }) {
    this.id = id;
    this.runs = [];
    this.edits = edits;
    this.edit = edit;
    this.mark = mark;
    this.skipped = skipped;
    for (const id2 of ids) {
      this.add(id2);
    }
  }
  /** Every edit made for the step, in order, as ids in the log. */
  get ids() {
    return this.runs.flatMap(({ clock, site, count }) => Array.from({ length: count }, (_, i) => [clock + i, site]));
  }
  add([clock, site]) {
    const last = this.runs[this.runs.length - 1];
    if (last && last.site === site && last.clock + last.count === clock) {
      last.count++;
    } else {
      this.runs.push({ clock, site, count: 1 });
    }
  }
  /** The edits to revert to take the step back or forward again. */
  revertible() {
    const { ids } = this;
    return ids.length === this.edits ? ids : ids.slice(-1);
  }
  /** Adds another of the step's own edits, after any undo and redo of it. */
  extend(id) {
    if (this.runs.reduce((sum, run) => sum + run.count, 0) > this.edits) {
      const { clock, site, count } = this.runs[this.runs.length - 1];
      this.runs = [{ clock: clock + count - 1, site, count: 1 }];
      this.edits = 1;
    }
    this.add(id);
    this.edits++;
  }
};
var EditHistory = class {
  current;
  undoStack;
  redoStack;
  /**
   * The most steps to keep: the oldest are dropped to make room for new
   * ones, and what they did can no longer be undone.
   */
  limit;
  constructor(limit = Infinity) {
    this.limit = limit;
    this.current = void 0;
    this.undoStack = [];
    this.redoStack = [];
  }
  checkpoint() {
    if (this.current) {
      if (this.current.edit !== null) {
        this.current.edit = compact(this.current.edit);
      }
      this.undoStack.push(this.current);
      this.current = void 0;
    }
  }
  /**
   * Records a local edit with the id it was given in the log. `mark` counts
   * the changes from outside the history so far. With `join`, the edit goes
   * in the latest group, whatever either of them did.
   */
  append(edit, id, mark = 0, join = false) {
    if (isNoop(edit)) {
      return;
    } else if (join && this[_join](edit, id, mark)) {
      return;
    } else if (this.redoStack.length) {
      this.redoStack.length = 0;
    }
    const current = this.current;
    if (current && current.mark === mark && current.edit !== null && !isComplex(current.edit) && !isComplex(edit)) {
      current.add(id);
      current.edits++;
      current.edit = current.edit.compose(edit);
      return;
    }
    this.checkpoint();
    const excess = this.undoStack.length + 1 - this.limit;
    if (excess > 0) {
      this.undoStack.splice(0, excess);
    }
    if (this.limit < 1) {
      return;
    }
    this.current = new HistoryGroup([id], { edit, mark });
  }
  canUndo() {
    return !!(this.current || this.undoStack.length);
  }
  canRedo() {
    return !!this.redoStack.length;
  }
  /**
   * Undoes the latest group which `revert` can take back: its own edits at
   * first, then whichever revert last undid or redid them. A group with
   * nothing left to take back is skipped. Returns the change, or null if
   * there was no such group.
   */
  undo(revert) {
    this.checkpoint();
    return step(this.undoStack, this.redoStack, revert);
  }
  /** Redoes the latest undone group, like undo(). */
  redo(revert) {
    this.checkpoint();
    return step(this.redoStack, this.undoStack, revert);
  }
  /** Every group which undo or redo could still revert. */
  groups() {
    return [
      ...this.current ? [this.current] : [],
      ...this.undoStack,
      ...this.redoStack
    ];
  }
  /**
   * Adds an edit to the latest group. Returns false if there is none which
   * it can join: right after an undo, the latest is not what came before.
   */
  [_join](edit, id, mark) {
    const group = this.current ?? this.undoStack[this.undoStack.length - 1];
    if (!group || group.skipped || this.redoStack.length) {
      return false;
    } else if (!this.current) {
      this.current = this.undoStack.pop();
    }
    group.extend(id);
    group.edit = group.edit !== null && group.mark === mark ? group.edit.compose(edit) : null;
    return true;
  }
};
function step(from, to, revert) {
  for (let group = from.pop(); group; group = from.pop()) {
    to.push(group);
    if (group.skipped) {
      group.skipped = false;
      continue;
    }
    const result = revert(group);
    if (result) {
      group.add(result.id);
      group.edit = compact(result.edit);
      group.mark = result.mark;
      return result.edit;
    }
    group.skipped = true;
  }
  return null;
}

// src/internal/keyer.ts
var Keyer = class {
  nextKey;
  keys;
  constructor() {
    this.nextKey = 0;
    this.keys = /* @__PURE__ */ new Map();
  }
  keyAt(i) {
    if (!this.keys.has(i)) {
      this.keys.set(i, this.nextKey++);
    }
    return this.keys.get(i);
  }
  transform(edit) {
    const operations = edit.operations();
    for (let i = operations.length - 1; i >= 0; i--) {
      const op = operations[i];
      switch (op.type) {
        case "delete": {
          for (let j = op.start + 1; j <= op.end; j++) {
            this.keys.delete(j);
          }
          this.keys = adjustKeysAfterDelete(
            this.keys,
            op.start,
            op.end - op.start
          );
          break;
        }
        case "insert": {
          this.keys = shiftKeysAfterInsert(
            this.keys,
            op.start,
            op.value.length
          );
          break;
        }
      }
    }
  }
};
function adjustKeysAfterDelete(keys, start, length) {
  const newKeys = /* @__PURE__ */ new Map();
  keys.forEach((value, key) => {
    if (key > start) {
      newKeys.set(key - length, value);
    } else {
      newKeys.set(key, value);
    }
  });
  return newKeys;
}
function shiftKeysAfterInsert(keys, start, length) {
  const newKeys = /* @__PURE__ */ new Map();
  keys.forEach((value, key) => {
    if (key >= start) {
      newKeys.set(key + length, value);
    } else {
      newKeys.set(key, value);
    }
  });
  return newKeys;
}

// src/internal/merge.ts
var import_edit4 = require("./edit.cjs");

// src/internal/codec.ts
var import_edit3 = require("./edit.cjs");

// src/internal/message.ts
var import_edit2 = require("./edit.cjs");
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
    const { parts } = new import_edit2.Edit(edit);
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
    new import_edit3.Edit(parts);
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
    new import_edit3.Edit(parts);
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

// src/internal/subseq.ts
function measure(subseq) {
  let length = 0, includedLength = 0, excludedLength = 0;
  for (let i = 0; i < subseq.length; i++) {
    const s = subseq[i];
    length += s;
    if (i % 2 === 0) {
      excludedLength += s;
    } else {
      includedLength += s;
    }
  }
  return { length, includedLength, excludedLength };
}
function pushSegment(subseq, length, included) {
  if (length < 0) {
    throw new RangeError("Negative length");
  } else if (length === 0) {
    return;
  } else if (!subseq.length) {
    if (included) {
      subseq.push(0, length);
    } else {
      subseq.push(length);
    }
  } else {
    const included1 = subseq.length % 2 === 0;
    if (included === included1) {
      subseq[subseq.length - 1] += length;
    } else {
      subseq.push(length);
    }
  }
}
function align(subseq1, subseq2) {
  if (measure(subseq1).length !== measure(subseq2).length) {
    throw new Error("Length mismatch");
  }
  const result = [];
  for (let i1 = 0, i2 = 0, length1 = 0, length2 = 0, included1 = true, included2 = true; i1 < subseq1.length || i2 < subseq2.length; ) {
    if (length1 === 0) {
      if (i1 >= subseq1.length) {
        throw new Error("Length mismatch");
      }
      length1 = subseq1[i1++];
      included1 = !included1;
    }
    if (length2 === 0) {
      if (i2 >= subseq2.length) {
        throw new Error("Size mismatch");
      }
      length2 = subseq2[i2++];
      included2 = !included2;
    }
    if (length1 < length2) {
      if (length1) {
        result.push([length1, included1, included2]);
      }
      length2 = length2 - length1;
      length1 = 0;
    } else if (length1 > length2) {
      if (length2) {
        result.push([length2, included1, included2]);
      }
      length1 = length1 - length2;
      length2 = 0;
    } else {
      if (length1) {
        result.push([length1, included1, included2]);
      }
      length1 = length2 = 0;
    }
  }
  return result;
}
function expand(subseq1, subseq2) {
  if (measure(subseq1).length !== measure(subseq2).excludedLength) {
    throw new Error("Length mismatch");
  }
  const result = [];
  for (let i1 = 0, i2 = 0, length1 = 0, included1 = true, included2 = true; i2 < subseq2.length; i2++) {
    let length2 = subseq2[i2];
    included2 = !included2;
    if (included2) {
      pushSegment(result, length2, false);
    } else {
      while (length2) {
        if (length1 === 0) {
          length1 = subseq1[i1++];
          included1 = !included1;
        }
        const minLength = Math.min(length1, length2);
        pushSegment(result, minLength, included1);
        length1 -= minLength;
        length2 -= minLength;
      }
    }
  }
  return result;
}

// src/internal/parts.ts
function synthesize(insertSeq, inserted, deleteSeq, deleted) {
  if (measure(insertSeq).includedLength !== inserted.length) {
    throw new Error("insertSeq and inserted string do not match in length");
  } else if (measure(deleteSeq).includedLength !== deleted.length) {
    throw new Error("deleteSeq and deleted string do not match in length");
  }
  const parts = [];
  let insertIndex = 0;
  let deleteIndex = 0;
  let position = 0;
  let pendingPos = -1;
  let pendingDeleted = "";
  let pendingInserted = "";
  function flushPending() {
    if (pendingPos >= 0 && (pendingDeleted || pendingInserted)) {
      parts.push(pendingPos, pendingDeleted, pendingInserted);
      pendingPos = -1;
      pendingDeleted = "";
      pendingInserted = "";
    }
  }
  const expandedDeleteSeq = expand(deleteSeq, insertSeq);
  for (const [length, deleting, inserting] of align(
    expandedDeleteSeq,
    insertSeq
  )) {
    if (deleting || inserting) {
      const deletedText = deleting ? deleted.slice(deleteIndex, deleteIndex + length) : "";
      const insertedText = inserting ? inserted.slice(insertIndex, insertIndex + length) : "";
      if (pendingPos >= 0 && position === pendingPos + pendingDeleted.length) {
        pendingDeleted += deletedText;
        pendingInserted += insertedText;
      } else {
        flushPending();
        pendingPos = position;
        pendingDeleted = deletedText;
        pendingInserted = insertedText;
      }
      if (deleting) {
        deleteIndex += length;
      }
      if (inserting) {
        insertIndex += length;
      }
    }
    if (!inserting || deleting) {
      position += length;
    }
  }
  flushPending();
  const totalLength = measure(deleteSeq).length;
  parts.push(totalLength);
  return parts;
}

// src/internal/merge.ts
var Entry = class {
  id;
  /**
   * The latest edits the author had seen, or null for the usual case: the
   * previous edit from the same copy alone.
   */
  parents;
  /**
   * The parts of the edit, against its author's document; null for a
   * revert. Parts, not an Edit, to keep the entry small.
   */
  edit;
  /** For a revert, the edits it reverts. */
  reverts;
  /** The reverts of this edit. It is active unless one of them is. */
  revertedBy;
  /** What the edit had seen from every copy other than its own. */
  base;
  /**
   * The change this edit made to this copy's document when it was
   * integrated. Undoing these, latest first, rewinds the document.
   */
  applied;
  /** Whether the union string still records which characters are this edit's. */
  live;
  /** The length of its author's document after it, if it is known. */
  length;
  constructor(id, parents, edit, base) {
    this.id = id;
    this.parents = parents;
    this.edit = edit;
    this.reverts = null;
    this.revertedBy = null;
    this.base = base;
    this.applied = void 0;
    this.live = true;
    this.length = edit ? lengthAfter(edit) : void 0;
  }
  get(site) {
    return site === this.id[1] ? this.id[0] : this.base.get(site);
  }
  *[Symbol.iterator]() {
    yield* this.base;
    yield [this.id[1], this.id[0]];
  }
};
var START = {};
var END = {};
var MIN_LIMIT = 64;
var MIN_HOLD = 32;
var MAX_HOLD = 8;
function lengthAfter(parts) {
  let length = parts[parts.length - 1];
  for (let i = 1; i < parts.length; i += 3) {
    length += parts[i + 1].length - parts[i].length;
  }
  return length;
}
function keyOf(id) {
  return id[0] + "@" + id[1];
}
function hasSeen(seen, entry) {
  return (seen.get(entry.id[1]) ?? 0) >= entry.id[0];
}
function isActive(entry, absent) {
  if (entry === absent) {
    return false;
  } else if (entry.revertedBy !== null) {
    for (const revert of entry.revertedBy) {
      if (isActive(revert, absent)) {
        return false;
      }
    }
  }
  return true;
}
function isActiveIn(entry, seen) {
  if (entry.revertedBy !== null) {
    for (const revert of entry.revertedBy) {
      if (hasSeen(seen, revert) && isActiveIn(revert, seen)) {
        return false;
      }
    }
  }
  return true;
}
function isVisible(segment, absent) {
  if (segment.dead || segment.ins !== null && !isActive(segment.ins, absent)) {
    return false;
  } else if (segment.dels !== null) {
    for (const entry of segment.dels) {
      if (isActive(entry, absent)) {
        return false;
      }
    }
  }
  return true;
}
function isVisibleIn(segment, seen) {
  if (segment.dead || segment.ins !== null && !(hasSeen(seen, segment.ins) && isActiveIn(segment.ins, seen))) {
    return false;
  } else if (segment.dels !== null) {
    for (const entry of segment.dels) {
      if (hasSeen(seen, entry) && isActiveIn(entry, seen)) {
        return false;
      }
    }
  }
  return true;
}
function closure(targets) {
  const result = /* @__PURE__ */ new Set();
  const stack = targets.slice();
  while (stack.length) {
    const entry = stack.pop();
    if (!result.has(entry)) {
      result.add(entry);
      if (entry.reverts !== null) {
        stack.push(...entry.reverts);
      }
    }
  }
  return result;
}
function indexAfter(entries, clock) {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = low + high >> 1;
    if (entries[mid].id[0] > clock) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}
function unapply(edit, text) {
  let result = "";
  let i = 0;
  for (const op of edit.operations()) {
    if (op.type === "retain") {
      result += text.slice(i, i + op.end - op.start);
      i += op.end - op.start;
    } else if (op.type === "delete") {
      result += op.value;
    } else {
      i += op.value.length;
    }
  }
  return result;
}
function split(segments, index, offset) {
  const segment = segments[index];
  const { end } = segment;
  segment.end = null;
  segments.splice(index + 1, 0, {
    text: segment.text.slice(offset),
    ins: segment.ins,
    dels: segment.dels,
    dead: false,
    left: segment.ins && endOf(segment),
    right: segment.right,
    start: null,
    end
  });
  segment.text = segment.text.slice(0, offset);
}
function startOf(segment) {
  return segment ? segment.start ??= {} : END;
}
function endOf(segment) {
  return segment ? segment.end ??= {} : START;
}
function plain(text) {
  return text ? [
    {
      text,
      ins: null,
      dels: null,
      dead: false,
      left: null,
      right: null,
      start: null,
      end: null
    }
  ] : [];
}
function place(segments, index, entry) {
  const left = endOf(segments[index - 1]);
  const isUnseen = (segment) => !segment.dead && segment.ins !== null && !hasSeen(entry, segment.ins);
  let end = index;
  if (index < segments.length && isUnseen(segments[index]) && segments[index].left !== left) {
    const { ins, right: right2 } = segments[index - 1] ?? {};
    if (ins && right2 && ins.base === entry.base && ins.id[1] === entry.id[1] && ins.id[0] === entry.id[0] - 1) {
      return [index, right2];
    }
    while (end < segments.length && isUnseen(segments[end])) {
      end++;
    }
    return [index, startOf(segments[end])];
  }
  const starts = /* @__PURE__ */ new Set();
  while (end < segments.length && isUnseen(segments[end])) {
    const { start } = segments[end++];
    if (start !== null) {
      starts.add(start);
    }
  }
  const right = startOf(segments[end]);
  const ends = /* @__PURE__ */ new Set();
  let result = index;
  let isTentative = false;
  for (let i = index; i < end; i++) {
    if (!isTentative) {
      result = i;
    }
    const segment = segments[i];
    if (segment.left === left) {
      if (segment.right === right) {
        if (compareIds(segment.ins.id, entry.id) < 0) {
          return [result, right];
        }
        isTentative = false;
      } else {
        isTentative = starts.has(segment.right);
      }
    } else if (!ends.has(segment.left)) {
      return [result, right];
    }
    if (segment.end !== null) {
      ends.add(segment.end);
    }
  }
  return [isTentative ? result : end, right];
}
function lift(segments, entry, all, length, cursor) {
  const want = length !== void 0;
  const insertSeq = [];
  const deleteSeq = [];
  let inserted = "";
  let deleted = "";
  let passed = 0;
  const pass = (size, deleting) => {
    passed += size;
    pushSegment(insertSeq, size, false);
    pushSegment(deleteSeq, size, deleting);
  };
  let i = 0;
  let offset = 0;
  const operations = new import_edit4.Edit(entry.edit).operations();
  let skipped = 0;
  if (cursor) {
    const start = operations[0].type === "retain" ? operations[0].end : 0;
    ({ index: i, length: skipped } = cursor);
    while (i > 0 && skipped >= start) {
      i--;
      if (isVisible(segments[i])) {
        skipped -= segments[i].text.length;
      }
    }
    cursor.length = skipped;
  }
  for (const op of operations) {
    if (cursor && op.type === "retain") {
      if (op === operations[operations.length - 1]) {
        break;
      }
      cursor.length += op.end - op.start - skipped;
    } else if (cursor && op.type === "insert") {
      cursor.length += op.value.length;
    }
    if (op.type === "insert") {
      if (offset > 0) {
        split(segments, i++, offset);
        offset = 0;
      }
      const left = endOf(segments[i - 1]);
      const [index, right] = all ? [i, startOf(segments[i])] : place(segments, i, entry);
      for (; i < index; i++) {
        if (want && isVisible(segments[i])) {
          pass(segments[i].text.length, false);
        }
      }
      segments.splice(i++, 0, {
        text: op.value,
        ins: entry,
        dels: null,
        dead: false,
        left,
        right,
        start: null,
        end: null
      });
      if (want) {
        pushSegment(insertSeq, op.value.length, true);
        inserted += op.value;
      }
      continue;
    }
    const deleting = op.type === "delete";
    const count = op.end - op.start - skipped;
    skipped = 0;
    for (let n = count; n > 0; ) {
      if (i >= segments.length) {
        throw new Error("Edit does not fit the document it was made for");
      }
      let segment = segments[i];
      const visible = all ? isVisible(segment) : isVisibleIn(segment, entry);
      if (!visible) {
        if (want && isVisible(segment)) {
          pass(segment.text.length, false);
        }
        i++;
        continue;
      }
      const size = Math.min(n, segment.text.length - offset);
      n -= size;
      if (!deleting) {
        if (want && isVisible(segment)) {
          pass(size, false);
        }
        offset += size;
        if (offset === segment.text.length) {
          i++;
          offset = 0;
        }
        continue;
      }
      if (offset > 0) {
        split(segments, i++, offset);
        offset = 0;
        segment = segments[i];
      }
      if (size < segment.text.length) {
        split(segments, i, size);
      }
      if (want && isVisible(segment)) {
        pass(size, true);
        deleted += segment.text;
      }
      segment.dels = segment.dels === null ? [entry] : [...segment.dels, entry];
      i++;
    }
  }
  if (cursor) {
    cursor.index = i;
    cursor.length -= offset;
  }
  if (!want) {
    return void 0;
  }
  pushSegment(insertSeq, length - passed, false);
  pushSegment(deleteSeq, length - passed, false);
  return new import_edit4.Edit(synthesize(insertSeq, inserted, deleteSeq, deleted));
}
function fold(segments, entries) {
  const result = [];
  let last;
  const dropMarker = () => {
    if (last !== void 0 && last.dead) {
      const before = result[result.length - 2];
      if (before === void 0 || before.ins === null) {
        result.pop();
        last = before;
      }
    }
  };
  for (const segment of segments) {
    if (segment.ins !== null && entries.has(segment.ins)) {
      if (isActive(segment.ins)) {
        segment.ins = null;
        segment.left = null;
        segment.right = null;
      } else {
        segment.dead = true;
      }
    }
    if (segment.dels !== null && segment.dels.some((e) => entries.has(e))) {
      if (segment.dels.some((e) => entries.has(e) && isActive(e))) {
        segment.dead = true;
      } else {
        const dels = segment.dels.filter((e) => !entries.has(e));
        segment.dels = dels.length ? dels : null;
      }
    }
    if (segment.dead) {
      if (last === void 0 || !last.dead) {
        segment.text = "";
        segment.ins = null;
        segment.dels = null;
        segment.left = null;
        segment.right = null;
        result.push(last = segment);
      }
      continue;
    }
    if (segment.ins === null) {
      dropMarker();
      if (segment.dels === null && last !== void 0 && last.ins === null && last.dels === null && !last.dead) {
        last.text += segment.text;
        last.end = segment.end;
        continue;
      }
    }
    result.push(last = segment);
  }
  dropMarker();
  return result;
}
function changeOf(segments, added) {
  const insertSeq = [];
  const deleteSeq = [];
  let inserted = "";
  let deleted = "";
  for (const segment of segments) {
    const before = isVisible(segment, added);
    const after = isVisible(segment);
    if (after && !before) {
      pushSegment(insertSeq, segment.text.length, true);
      inserted += segment.text;
    } else if (before) {
      pushSegment(insertSeq, segment.text.length, false);
      pushSegment(deleteSeq, segment.text.length, !after);
      if (!after) {
        deleted += segment.text;
      }
    }
  }
  return new import_edit4.Edit(synthesize(insertSeq, inserted, deleteSeq, deleted));
}
var BLOCK = 1024;
function createLog(id, value = "") {
  return {
    id,
    value,
    length: value.length,
    clock: 0,
    packed: [],
    packAt: 2 * BLOCK,
    entries: [],
    order: [],
    sites: /* @__PURE__ */ new Map(),
    heads: /* @__PURE__ */ new Map(),
    waiting: [],
    version: /* @__PURE__ */ new Map(),
    latest: /* @__PURE__ */ new Map(),
    trimmed: /* @__PURE__ */ new Map(),
    trimmedHeads: [],
    floor: /* @__PURE__ */ new Map(),
    floorHeads: [],
    segments: plain(value),
    live: [],
    folded: /* @__PURE__ */ new Map(),
    peers: /* @__PURE__ */ new Map(),
    forgotten: /* @__PURE__ */ new Set(),
    hold: null
  };
}
function joinLog(id, snapshot) {
  const log = createLog(id, snapshot.base);
  for (const other in snapshot.trimmed) {
    const clock = snapshot.trimmed[other];
    log.trimmed.set(other, clock);
    log.floor.set(other, clock);
    log.version.set(other, clock);
    log.clock = Math.max(log.clock, clock);
  }
  log.trimmedHeads = snapshot.heads.slice();
  log.floorHeads = snapshot.heads.slice();
  for (const head of snapshot.heads) {
    log.heads.set(keyOf(head), head);
  }
  for (const message of snapshot.messages) {
    receiveMessage(log, message);
  }
  return log;
}
function readValue(log) {
  if (log.value === null) {
    let value = "";
    for (const segment of log.segments) {
      if (isVisible(segment)) {
        value += segment.text;
      }
    }
    log.value = value;
  }
  return log.value;
}
function addEdit(log, edit) {
  const length = edit.parts[edit.parts.length - 1];
  if (length !== log.length) {
    throw new Error(
      `Edit is for a document of length ${length}, but the document has length ${log.length}`
    );
  }
  const message = {
    id: [log.clock + 1, log.id],
    parents: Array.from(log.heads.values()),
    edit: edit.parts.slice()
  };
  checkFits(log, message, log.length);
  integrate(log, message);
  return message;
}
function receiveMessage(log, message, onStep) {
  let change = null;
  admit(log, message, (next) => {
    const step2 = integrate(log, next);
    change = change ? change.compose(step2) : step2;
    onStep?.(next, step2);
  }, () => log.length);
  return change;
}
function admit(log, message, add, length) {
  checkMessage(message);
  if (hasEdit(log, message.id)) {
    return;
  }
  log.waiting.push(message);
  let error;
  for (let progress = true; progress; ) {
    progress = false;
    for (let i = 0; i < log.waiting.length; i++) {
      const next = log.waiting[i];
      if (hasEdit(log, next.id)) {
        log.waiting.splice(i--, 1);
      } else if (next.parents.every((parent) => hasEdit(log, parent))) {
        log.waiting.splice(i--, 1);
        try {
          unpackFor(log, next.parents, next.revert);
          if (isTrimmed(log, next)) {
            throw new TrimmedError(next.id);
          }
          checkFits(log, next, length?.());
        } catch (err) {
          error = worse(error, err);
          continue;
        }
        add(next);
        progress = true;
      }
    }
  }
  if (error) {
    throw error;
  }
}
function worse(a, b) {
  return !a || b instanceof TrimmedError && !(a instanceof TrimmedError) ? b : a;
}
function areHeads(log, parents) {
  return parents.length === log.heads.size && parents.every((parent) => log.heads.has(keyOf(parent)));
}
function checkFits(log, message, length) {
  const { id, parents, edit, revert } = message;
  const fail = () => {
    throw new Error(
      `Edit ${id[0]}@${id[1]} does not fit the document it was made for`
    );
  };
  if (revert) {
    const seen2 = new Entry(id, null, null, seenOf(log, id, parents));
    if (!revert.every(([clock, site]) => (seen2.get(site) ?? 0) >= clock)) {
      fail();
    }
    return;
  }
  const parts = edit;
  const expected = parts[parts.length - 1];
  const direct = length !== void 0 && areHeads(log, parents);
  const known = direct ? length : parents.length === 1 ? entryOf(log, parents[0])?.length : void 0;
  if (known !== void 0) {
    if (known !== expected) {
      fail();
    } else if (parts.every((part, i2) => i2 % 3 !== 1 || part === "")) {
      return;
    }
  }
  const seen = new Entry(id, null, null, seenOf(log, id, parents));
  if (!direct) {
    enlivenUnseen(log, seen);
  }
  let start = 0;
  let i = 0;
  for (const segment of log.segments) {
    if (!(direct ? isVisible(segment) : isVisibleIn(segment, seen))) {
      continue;
    }
    const { text } = segment;
    const end = start + text.length;
    for (; i < parts.length - 1; i += 3) {
      const at = parts[i];
      const deleted = parts[i + 1];
      const from = Math.max(at, start);
      const to = Math.min(at + deleted.length, end);
      if (from < to && deleted.slice(from - at, to - at) !== text.slice(from - start, to - start)) {
        fail();
      } else if (at + deleted.length > end) {
        break;
      }
    }
    start = end;
  }
  if (start !== expected) {
    fail();
  }
}
function isTrimmed(log, { parents, revert }) {
  return !hasSeenFloor(log, parents) || (revert ?? []).some((id) => hasEdit(log, id) && !entryOf(log, id));
}
function hasSeenFloor(log, parents) {
  return parents.some((parent) => entryOf(log, parent)) || log.floorHeads.every(([clock, site]) => parents.some((parent) => parent[0] === clock && parent[1] === site));
}
function hasEdit(log, id) {
  return !!entryOf(log, id) || id[0] <= (log.floor.get(id[1]) ?? 0);
}
function countEdits(log) {
  return log.packed.reduce((sum, block) => sum + block.count, 0) + log.entries.length;
}
function snapshotLog(log) {
  let base = readValue(log);
  const packed = log.packed.map(readBlock);
  const applied = [
    ...packed.flatMap((block) => block.applied),
    ...log.order.map((entry) => entry.applied)
  ];
  if (applied.length) {
    let changes = applied.map((parts) => new import_edit4.Edit(parts));
    while (changes.length > 1) {
      const composed = [];
      for (let i = 0; i < changes.length; i += 2) {
        composed.push(
          i + 1 < changes.length ? changes[i].compose(changes[i + 1]) : changes[i]
        );
      }
      changes = composed;
    }
    base = unapply(changes[0], base);
  }
  return {
    base,
    trimmed: Object.fromEntries(log.trimmed),
    heads: log.trimmedHeads.slice(),
    messages: [
      ...packed.flatMap((block) => block.messages),
      ...messagesOf(log.entries, log.floor),
      ...log.waiting
    ]
  };
}
function checkTrimmed(trimmed, version) {
  for (const [site, clock] of trimmed) {
    if (clockIn(version, site) < clock) {
      throw new TrimmedError([
        clock,
        site
      ], "is not in the version, and this copy has trimmed it");
    }
  }
}
function messagesSince(log, version) {
  checkTrimmed(log.trimmed, version);
  const lacks = ([clock, site]) => clockIn(version, site) < clock;
  let first = log.packed.length;
  for (let { floor } = log; first > 0; { floor } = log.packed[first]) {
    if (![...floor].some(([site, clock]) => lacks([clock, site]))) {
      break;
    }
    first--;
  }
  return [
    ...log.packed.slice(first).flatMap((block) => readBlock(block).messages),
    ...messagesOf(log.entries, log.floor),
    ...log.waiting
  ].filter((message) => lacks(message.id));
}
function messagesOf(entries, floor) {
  const previous = /* @__PURE__ */ new Map();
  for (const [site, clock] of floor) {
    previous.set(site, [clock, site]);
  }
  return entries.map((entry) => {
    const parents = entry.parents ?? [previous.get(entry.id[1])];
    previous.set(entry.id[1], entry.id);
    return {
      id: entry.id,
      parents,
      ...entry.edit ? { edit: entry.edit.slice() } : { revert: entry.reverts.map((target) => target.id) }
    };
  });
}
function pack(log) {
  if (log.entries.length < log.packAt) {
    return;
  }
  let k = log.entries.length - BLOCK;
  const live = log.entries.findIndex((entry) => entry.live);
  if (live !== -1) {
    k = Math.min(k, live);
  }
  k = closedBefore(log, k);
  const entries = log.entries.slice(0, k);
  const order = log.order.slice(0, k);
  let block;
  if (k >= BLOCK / 2) {
    const positions = new Map(entries.map((entry, i) => [entry, i]));
    const isInOrder = order.every((entry, i) => entry === entries[i]);
    try {
      block = {
        count: k,
        messages: encodeMessages(messagesOf(entries, log.floor)),
        order: isInOrder ? null : Uint32Array.from(order, (entry) => positions.get(entry)),
        applied: order.every((entry) => entry.edit !== null && isSame(entry.edit, entry.applied)) ? null : encodeMessages(
          order.map((entry, i) => ({
            id: [i + 1, ""],
            parents: i ? [[i, ""]] : [],
            edit: entry.applied
          }))
        ),
        floor: log.floor,
        floorHeads: log.floorHeads
      };
    } catch (_err) {
    }
  }
  if (block) {
    detach(log, k);
    log.packed.push(block);
  }
  log.packAt = log.entries.length + BLOCK;
}
function isSame(a, b) {
  return a === b || a.length === b.length && a.every((part, i) => part === b[i]);
}
function readBlock(block) {
  const messages = decodeMessages(block.messages);
  return {
    messages,
    applied: block.applied ? decodeMessages(block.applied).map((message) => message.edit) : Array.from(messages, (_, i) => messages[block.order ? block.order[i] : i].edit)
  };
}
function unpack(log) {
  const block = log.packed.pop();
  const { messages, applied } = readBlock(block);
  const { entries: after, sites: sitesAfter } = log;
  log.floor = block.floor;
  log.floorHeads = block.floorHeads;
  log.entries = [];
  log.sites = /* @__PURE__ */ new Map();
  for (const message of messages) {
    const entry = createEntry(log, message);
    entry.live = false;
    log.entries.push(entry);
    const own = log.sites.get(entry.id[1]);
    if (own) {
      own.push(entry);
    } else {
      log.sites.set(entry.id[1], [entry]);
    }
    if (message.revert) {
      link(log, entry, message.revert);
    }
  }
  const order = applied.map((parts, i) => {
    const entry = log.entries[block.order ? block.order[i] : i];
    entry.applied = parts;
    return entry;
  });
  log.order = order.concat(log.order);
  log.entries = log.entries.concat(after);
  for (const [site, own] of log.sites) {
    const [clock] = own[own.length - 1].id;
    log.folded.set(site, Math.max(log.folded.get(site) ?? 0, clock));
  }
  for (const [site, own] of sitesAfter) {
    log.sites.set(site, (log.sites.get(site) ?? []).concat(own));
  }
  log.packAt = log.entries.length + BLOCK;
}
function unpackFor(log, parents, reverts = []) {
  while (log.packed.length && (!hasSeenFloor(log, parents) || reverts.some(
    ([clock, site]) => clock <= (log.floor.get(site) ?? 0) && clock > (log.trimmed.get(site) ?? 0)
  ))) {
    unpack(log);
  }
}
function trimLog(log, versions, keep) {
  const known = /* @__PURE__ */ new Map();
  for (const [site, seen] of log.latest) {
    if (site !== log.id) {
      known.set(site, new Map(seen));
    }
  }
  for (const site of log.version.keys()) {
    if (site !== log.id && !known.has(site) && !log.forgotten.has(site)) {
      known.set(site, /* @__PURE__ */ new Map());
    }
  }
  for (const site in versions) {
    if (site === log.id) {
      continue;
    }
    const report = versions[site];
    let covered = known.get(site);
    if (!covered) {
      covered = /* @__PURE__ */ new Map();
      known.set(site, covered);
    }
    if (clockIn(report, site) <= (log.version.get(site) ?? 0)) {
      for (const other in report) {
        if ((covered.get(other) ?? 0) < report[other]) {
          covered.set(other, report[other]);
        }
      }
    }
  }
  let count = 0;
  while (log.packed.length) {
    const next = log.packed[1];
    const floor = next ? next.floor : log.floor;
    if (keep && keep[0] <= Math.max(...floor.values()) || Array.from(known.values()).some((covered) => Array.from(floor).some(([site, clock]) => (covered.get(site) ?? 0) < clock))) {
      break;
    }
    count += log.packed.shift().count;
    log.trimmed = new Map(floor);
    log.trimmedHeads = next ? next.floorHeads : log.floorHeads;
  }
  let k = 0;
  while (!log.packed.length && k < log.entries.length) {
    if (keep && compareIds(log.entries[k].id, keep) >= 0) {
      break;
    }
    const isEverywhere = (entry) => {
      const [clock, site] = entry.id;
      for (const covered of known.values()) {
        if ((covered.get(site) ?? 0) < clock) {
          return false;
        }
      }
      return entry.revertedBy === null || entry.revertedBy.every(isEverywhere);
    };
    if (!isEverywhere(log.entries[k])) {
      break;
    }
    k++;
  }
  k = closedBefore(log, k);
  if (k) {
    detach(log, k);
    log.trimmed = new Map(log.floor);
    log.trimmedHeads = log.floorHeads;
  }
  if (k + count) {
    for (const peer of log.peers.values()) {
      peer.unseen = countUnseen(log, peer.seen);
    }
  }
  return k + count;
}
function closedBefore(log, k) {
  for (let cut = -1; cut !== k; ) {
    cut = k = checkpointBefore(log, k);
    for (let i = 0; i < k; i++) {
      if (revertedAfter(log, log.entries[i], k)) {
        k = i;
        break;
      }
    }
  }
  return k;
}
function detach(log, k) {
  const folding = /* @__PURE__ */ new Set();
  const heads = new Map(log.floorHeads.map((head) => [keyOf(head), head]));
  const floor = new Map(log.floor);
  const counts = /* @__PURE__ */ new Map();
  for (const entry of log.entries.splice(0, k)) {
    const [clock, site] = entry.id;
    for (const parent of entry.parents ?? [[floor.get(site), site]]) {
      heads.delete(keyOf(parent));
    }
    heads.set(keyOf(entry.id), entry.id);
    floor.set(site, clock);
    counts.set(site, (counts.get(site) ?? 0) + 1);
    log.hold?.entries.delete(entry);
    if (entry.live) {
      entry.live = false;
      folding.add(entry);
    }
  }
  for (const [site, count] of counts) {
    const entries = log.sites.get(site).slice(count);
    if (entries.length) {
      log.sites.set(site, entries);
    } else {
      log.sites.delete(site);
    }
  }
  log.floor = floor;
  log.floorHeads = Array.from(heads.values());
  log.order = log.order.slice(k);
  if (folding.size) {
    log.live = log.live.filter((entry) => entry.live);
    log.segments = fold(log.segments, folding);
  }
}
function placeSelection(log, {
  id,
  parents,
  selection
}) {
  if (!parents.every((parent) => hasEdit(log, parent))) {
    return void 0;
  } else if (!selection) {
    return null;
  }
  unpackFor(log, parents);
  const seen = new Map(log.floor);
  for (const parent of parents) {
    for (const [site, clock] of entryOf(log, parent) ?? []) {
      seen.set(site, Math.max(seen.get(site) ?? 0, clock));
    }
  }
  const unseen = countUnseen(log, seen);
  if (id !== log.id) {
    const limit = log.peers.get(id)?.limit ?? MIN_LIMIT;
    log.peers.set(id, { seen, unseen, limit: Math.max(limit, 2 * unseen) });
  }
  enlivenUnseen(log, seen);
  const { start, end, direction } = selection;
  if (start === end) {
    const index = placeIndex(log, seen, start, false);
    return { start: index, end: index, direction };
  }
  const from = placeIndex(log, seen, start, true);
  const to = Math.max(from, placeIndex(log, seen, end, false));
  return { start: from, end: to, direction };
}
function placeIndex(log, seen, index, after) {
  let result = 0;
  if (index === 0 && !after) {
    return result;
  }
  for (const segment of log.segments) {
    const { length } = segment.text;
    const visible = isVisible(segment);
    if (isVisibleIn(segment, seen)) {
      if (after ? index < length : index <= length) {
        return result + (visible ? index : 0);
      }
      index -= length;
    }
    result += visible ? length : 0;
  }
  return result;
}
var _log = /* @__PURE__ */ Symbol.for("Review._log");
var _cursor = /* @__PURE__ */ Symbol.for("Review._cursor");
var _add = /* @__PURE__ */ Symbol.for("Review._add");
var _seen = /* @__PURE__ */ Symbol.for("Review._seen");
var Review = class {
  /**
   * Every edit, in an order in which each comes after all it had seen. One
   * which is received late can go between others.
   */
  messages;
  constructor(log) {
    const { base, messages } = snapshotLog(log);
    messages.length -= log.waiting.length;
    this.messages = [];
    const all = createLog(log.id, base);
    all.trimmed = new Map(log.trimmed);
    all.floor = all.trimmed;
    all.version = new Map(log.trimmed);
    all.trimmedHeads = log.trimmedHeads.slice();
    all.floorHeads = all.trimmedHeads;
    for (const head of all.trimmedHeads) {
      all.heads.set(keyOf(head), head);
    }
    this[_log] = all;
    this[_cursor] = { index: 0, length: 0 };
    for (const message of messages) {
      this[_add](message);
    }
    for (const message of log.waiting) {
      this.receive(message);
    }
  }
  /** The latest version it has: that of the state, if nothing is missing. */
  get version() {
    return Object.fromEntries(this[_log].version);
  }
  /**
   * Takes in an edit made since, to keep a page up to date without replaying
   * the history: any message which the state sends or receives. As for a
   * state, they can come in any order and more than once, and one which
   * depends on an edit still to come waits for it.
   */
  receive(message) {
    admit(this[_log], message, (next) => this[_add](next));
  }
  /** The text as of a version. */
  read(version) {
    const seen = this[_seen](version);
    let text = "";
    for (const segment of this[_log].segments) {
      if (isVisibleIn(segment, seen)) {
        text += segment.text;
      }
    }
    return text;
  }
  /**
   * The text of two versions as one, in runs which say what changed from the
   * first to the second. From the start of the history to the end, if not
   * given: then the runs which are not deleted are the text now, each with
   * the edit which typed it.
   *
   * Text which came and went in between is left out, unless `gone` is set. To
   * reject only the last of the edits in one place would bring it back, so an
   * app which rejects several edits as one change needs to know of it.
   */
  compare(from, to, { gone = false } = {}) {
    const before = from ? this[_seen](from) : this[_log].trimmed;
    const after = to ? this[_seen](to) : this[_log].version;
    const spans = [];
    let start = 0;
    for (const segment of this[_log].segments) {
      const was = isVisibleIn(segment, before);
      const is = isVisibleIn(segment, after);
      const id = segment.ins && segment.ins.id;
      let change = null;
      let by = [];
      if (was !== is) {
        change = is ? "insert" : "delete";
        by = causesOf(segment, before, after);
      } else if (!is) {
        if (!gone || !segment.ins || hasSeen(before, segment.ins) || !hasSeen(after, segment.ins)) {
          continue;
        }
        change = "gone";
        by = [
          segment.ins,
          ...segment.ins.revertedBy ?? [],
          ...segment.dels ?? []
        ].filter(
          (entry) => entry === segment.ins || hasSeen(after, entry) && isActiveIn(entry, after)
        ).map((entry) => entry.id).sort(compareIds);
      }
      const last = spans[spans.length - 1];
      if (last && last.change === change && isSameId(last.id, id) && last.by.length === by.length && last.by.every((cause, i) => isSameId(cause, by[i]))) {
        last.text += segment.text;
      } else {
        spans.push({ text: segment.text, start, change, id, by });
      }
      if (change !== "gone") {
        start += segment.text.length;
      }
    }
    return spans;
  }
  [_add](message) {
    const log = this[_log];
    const { id, parents, revert } = message;
    const entry = createEntry(log, message);
    const direct = areHeads(log, parents);
    if (revert) {
      link(log, entry, revert);
    } else {
      lift(
        log.segments,
        entry,
        direct,
        void 0,
        direct ? this[_cursor] : void 0
      );
    }
    if (revert || !direct) {
      this[_cursor] = { index: 0, length: 0 };
    }
    let position = log.entries.length;
    while (position && compareIds(log.entries[position - 1].id, id) > 0) {
      position--;
    }
    log.entries.splice(position, 0, entry);
    this.messages.splice(position, 0, message);
    const own = log.sites.get(id[1]);
    if (own) {
      own.push(entry);
    } else {
      log.sites.set(id[1], [entry]);
    }
    for (const parent of parents) {
      log.heads.delete(keyOf(parent));
    }
    log.heads.set(keyOf(id), id);
    log.version.set(id[1], id[0]);
  }
  [_seen](version) {
    checkTrimmed(this[_log].trimmed, version);
    return new Map(Object.entries(version));
  }
};
function isSameId(a, b) {
  return a === b || !!a && !!b && compareIds(a, b) === 0;
}
function causesOf(segment, before, after) {
  const causes = /* @__PURE__ */ new Map();
  const isIn = (entry, seen) => hasSeen(seen, entry) && isActiveIn(entry, seen);
  const add = (entry) => {
    if (isIn(entry, before) === isIn(entry, after)) {
      return;
    } else if (hasSeen(before, entry) !== hasSeen(after, entry)) {
      causes.set(keyOf(entry.id), entry.id);
    } else {
      entry.revertedBy.forEach(add);
    }
  };
  if (segment.ins) {
    add(segment.ins);
  }
  segment.dels?.forEach(add);
  return Array.from(causes.values()).sort(compareIds);
}
function forgetCopy(log, id) {
  log.latest.delete(id);
  log.peers.delete(id);
  log.forgotten.add(id);
}
function revertEdits(log, ids, change) {
  unpackFor(log, Array.from(log.heads.values()), ids);
  const known = change !== void 0 && !log.live.length;
  if (known) {
    if (!change.operations().some((op) => op.type !== "retain") || !ids.some((id) => entryOf(log, id))) {
      return null;
    }
  } else if (!reverting(log, ids)) {
    return null;
  }
  const message = {
    id: [log.clock + 1, log.id],
    parents: Array.from(log.heads.values()),
    revert: ids.filter((id) => entryOf(log, id))
  };
  const edit = integrate(log, message, known ? change : void 0);
  return { message, edit };
}
function reverting(log, ids) {
  unpackFor(log, Array.from(log.heads.values()), ids);
  const targets = [];
  for (const id of ids) {
    const entry = entryOf(log, id);
    if (entry && !targets.includes(entry)) {
      targets.push(entry);
    }
  }
  if (!targets.length) {
    return null;
  }
  holdFor(log, targets);
  const probe = new Entry([log.clock + 1, log.id], [], null, /* @__PURE__ */ new Map());
  link(log, probe, targets.map((target) => target.id));
  try {
    const change = changeOf(log.segments, probe);
    return change.parts.length > 1 ? change : null;
  } finally {
    for (const target of targets) {
      const others = target.revertedBy.filter((other) => other !== probe);
      target.revertedBy = others.length ? others : null;
    }
  }
}
function revertedAfter(log, entry, k) {
  if (entry.revertedBy !== null) {
    for (const revert of entry.revertedBy) {
      if (indexOf(log, revert.id) >= k || revertedAfter(log, revert, k)) {
        return true;
      }
    }
  }
  return false;
}
function link(log, entry, ids) {
  const targets = [];
  for (const id of ids) {
    const target = entryOf(log, id);
    if (target && !targets.includes(target)) {
      targets.push(target);
      target.revertedBy = target.revertedBy === null ? [entry] : [...target.revertedBy, entry];
    }
  }
  entry.reverts = targets;
}
function holdFor(log, targets) {
  const affected = closure(targets);
  if (Array.from(affected).every((entry) => entry.live)) {
    if (log.hold) {
      log.hold.idle = 0;
    }
    return;
  }
  const size = log.hold ? log.hold.size * 2 : MIN_HOLD;
  const entries = new Set(affected);
  for (const entry of affected) {
    const i = indexOf(log, entry.id);
    const end = Math.min(log.entries.length, i + size + 1);
    for (let j = Math.max(0, i - size); j < end; j++) {
      entries.add(log.entries[j]);
    }
  }
  for (const entry of log.entries) {
    if (entry.reverts !== null && entry.reverts.some((e) => entries.has(e))) {
      for (const other of closure([entry])) {
        entries.add(other);
      }
    }
  }
  log.hold = { size, entries, idle: 0 };
  enliven(log, entries);
}
function enliven(log, entries) {
  let first;
  let covered = true;
  for (const entry of entries) {
    covered &&= entry.live;
    if (!first || compareIds(entry.id, first.id) < 0) {
      first = entry;
    }
  }
  if (!covered) {
    refresh(log, indexOf(log, first.id), (entry) => entries.has(entry));
  }
}
function enlivenUnseen(log, seen) {
  if (isStale(log, seen)) {
    const entries = [];
    for (const [site, own] of log.sites) {
      entries.push(...own.slice(indexAfter(own, seen.get(site) ?? 0)));
    }
    enliven(log, closure(entries));
  }
}
function windowStart(log, k) {
  for (; ; ) {
    let earliest = k;
    for (let i = k; i < log.entries.length; i++) {
      const entry = log.entries[i];
      if (entry.reverts !== null) {
        for (const target of closure(entry.reverts)) {
          earliest = Math.min(earliest, indexOf(log, target.id));
        }
      }
    }
    if (earliest >= k) {
      return k;
    }
    k = checkpointBefore(log, earliest);
  }
}
function seenOf(log, id, parents) {
  if (parents.length === 1 && parents[0][1] === id[1]) {
    const parent = entryOf(log, parents[0]);
    if (parent) {
      let covered = true;
      for (const [site, clock] of log.floor) {
        if ((parent.get(site) ?? 0) < clock) {
          covered = false;
          break;
        }
      }
      if (covered) {
        return parent.base;
      }
    }
  }
  const seen = new Map(log.floor);
  for (const parent of parents) {
    const entry = entryOf(log, parent);
    if (!entry) {
      continue;
    }
    for (const [site, clock] of entry) {
      if ((seen.get(site) ?? 0) < clock) {
        seen.set(site, clock);
      }
    }
  }
  seen.delete(id[1]);
  return seen;
}
function createEntry(log, { id, parents, edit }) {
  const own = log.sites.get(id[1]);
  const last = own ? own[own.length - 1].id[0] : log.floor.get(id[1]);
  const implied = parents.length === 1 && parents[0][0] === last && parents[0][1] === id[1];
  return new Entry(
    id,
    implied ? null : parents,
    edit ? new import_edit4.Edit(edit).parts : null,
    seenOf(log, id, parents)
  );
}
function integrate(log, message, known) {
  const { id, parents } = message;
  if (message.revert && !known) {
    holdFor(
      log,
      message.revert.map((target) => entryOf(log, target)).filter((e) => !!e)
    );
  }
  const entry = createEntry(log, message);
  const direct = areHeads(log, parents);
  let position = log.entries.length;
  while (position > 0 && compareIds(log.entries[position - 1].id, id) > 0) {
    position--;
  }
  log.entries.splice(position, 0, entry);
  for (const parent of parents) {
    log.heads.delete(keyOf(parent));
  }
  log.heads.set(keyOf(id), id);
  log.version.set(id[1], id[0]);
  log.latest.set(id[1], entry);
  log.forgotten.delete(id[1]);
  log.clock = Math.max(log.clock, id[0]);
  let entries = log.sites.get(id[1]);
  if (!entries) {
    log.sites.set(id[1], entries = []);
  }
  entries.push(entry);
  const unseen = direct ? 0 : countUnseen(log, entry);
  for (const [site, peer] of log.peers) {
    if (site !== id[1]) {
      peer.unseen++;
    }
  }
  if (id[1] !== log.id) {
    const peer = log.peers.get(id[1]);
    if (peer) {
      peer.seen = entry;
      peer.unseen = unseen;
      peer.limit = Math.max(peer.limit, 2 * unseen);
    } else {
      log.peers.set(id[1], {
        seen: entry,
        unseen,
        limit: Math.max(MIN_LIMIT, 2 * unseen)
      });
    }
  }
  if (message.revert) {
    link(log, entry, message.revert);
  }
  let change;
  if (known) {
    const applied = new Entry(id, parents, known.parts, entry.base);
    lift(log.segments, applied, true);
    log.segments = fold(log.segments, /* @__PURE__ */ new Set([applied]));
    change = known;
    entry.live = false;
    if ((log.folded.get(id[1]) ?? 0) < id[0]) {
      log.folded.set(id[1], id[0]);
    }
  } else if (entry.reverts !== null) {
    change = changeOf(log.segments, entry);
    log.live.push(entry);
  } else if (direct) {
    lift(log.segments, entry, true);
    change = new import_edit4.Edit(entry.edit);
    log.live.push(entry);
  } else if (isStale(log, entry)) {
    change = replay(log, position, entry);
  } else {
    change = lift(log.segments, entry, false, log.length);
    log.live.push(entry);
  }
  entry.applied = change.parts;
  log.order.push(entry);
  log.value = null;
  log.length = lengthAfter(change.parts);
  if (direct) {
    entry.length = log.length;
  }
  const { hold } = log;
  if (hold && !message.revert && ++hold.idle > hold.size) {
    log.hold = null;
  } else if (hold && entry.live) {
    hold.entries.add(entry);
    for (const oldest of hold.entries) {
      if (hold.entries.size <= MAX_HOLD * hold.size) {
        break;
      }
      hold.entries.delete(oldest);
    }
  }
  settle(log);
  pack(log);
  return change;
}
function countUnseen(log, seen) {
  let count = 0;
  for (const [site, entries] of log.sites) {
    count += entries.length - indexAfter(entries, seen.get(site) ?? 0);
  }
  for (let i = 0; i < log.packed.length; i++) {
    const floor = log.packed[i + 1]?.floor ?? log.floor;
    if (Array.from(floor).some(([site, clock]) => (seen.get(site) ?? 0) < clock)) {
      count += log.packed[i].count;
    }
  }
  return count;
}
function isStale(log, seen) {
  for (const [site, clock] of log.folded) {
    if ((seen.get(site) ?? 0) < clock) {
      return true;
    }
  }
  return false;
}
function pinnedTest(log) {
  const peers = [];
  for (const peer of log.peers.values()) {
    if (peer.unseen > 0 && peer.unseen <= peer.limit) {
      peers.push(peer);
    }
  }
  const floors = /* @__PURE__ */ new Map();
  return (entry) => {
    const [clock, site] = entry.id;
    let floor = floors.get(site);
    if (floor === void 0) {
      floor = Infinity;
      for (const peer of peers) {
        floor = Math.min(floor, peer.seen.get(site) ?? 0);
      }
      floors.set(site, floor);
    }
    return clock > floor;
  };
}
function settle(log) {
  if (!log.live.length) {
    return;
  }
  const pinned = pinnedTest(log);
  const settled = (entry) => (!entry.live || !(pinned(entry) || log.hold?.entries.has(entry))) && (entry.revertedBy === null || entry.revertedBy.every(settled));
  const folding = /* @__PURE__ */ new Set();
  for (const entry of log.live) {
    if (settled(entry)) {
      const [clock, site] = entry.id;
      entry.live = false;
      folding.add(entry);
      if ((log.folded.get(site) ?? 0) < clock) {
        log.folded.set(site, clock);
      }
    }
  }
  if (folding.size) {
    log.live = log.live.filter((entry) => entry.live);
    log.segments = fold(log.segments, folding);
  }
}
function entryOf(log, id) {
  const entry = log.entries[indexOf(log, id)];
  return entry && entry.id[0] === id[0] && entry.id[1] === id[1] ? entry : void 0;
}
function indexOf(log, id) {
  let low = 0;
  let high = log.entries.length;
  while (low < high) {
    const mid = low + high >> 1;
    if (compareIds(log.entries[mid].id, id) < 0) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}
function checkpointBefore(log, position) {
  let first;
  let k = position;
  let scanned = log.entries.length;
  for (; ; ) {
    for (let i = scanned - 1; i >= k; i--) {
      const entry = log.entries[i];
      for (const [site, entries] of log.sites) {
        const other = entries[indexAfter(entries, entry.get(site) ?? 0)];
        if (other && compareIds(other.id, entry.id) < 0 && (!first || compareIds(other.id, first.id) < 0)) {
          first = other;
        }
      }
    }
    scanned = k;
    if (!first) {
      return k;
    }
    const next = indexOf(log, first.id);
    if (next >= k) {
      return k;
    }
    k = next;
  }
}
function rebuild(log, k, keep, added, left) {
  const window = log.entries.slice(k);
  const size = window.length;
  let text = readValue(log);
  for (let i = 1, n = size - (added ? 1 : 0); i <= n; i++) {
    text = unapply(new import_edit4.Edit(log.order[log.order.length - i].applied), text);
  }
  const queues = /* @__PURE__ */ new Map();
  for (let i = 0; i < size; i++) {
    const site = window[i].id[1];
    let queue = queues.get(site);
    if (!queue) {
      queues.set(site, queue = { indexes: [], head: 0, floors: [] });
    }
    queue.indexes.push(i);
  }
  for (const [site, { floors }] of queues) {
    floors[size] = Infinity;
    for (let i = size - 1; i >= 0; i--) {
      floors[i] = Math.min(floors[i + 1], window[i].get(site) ?? 0);
    }
  }
  const seenBy = [];
  for (let i = 0; i < size; i++) {
    for (const queue of queues.values()) {
      const floor = queue.floors[i + 1];
      while (queue.head < queue.indexes.length) {
        const index = queue.indexes[queue.head];
        if (index > i || window[index].id[0] > floor) {
          break;
        }
        queue.head++;
        seenBy[index] = i;
      }
    }
  }
  const positions = /* @__PURE__ */ new Map();
  for (let i = 0; i < size; i++) {
    positions.set(window[i], i);
  }
  const steps = [];
  const buckets = /* @__PURE__ */ new Map();
  for (let j = size - 1; j >= 0; j--) {
    const entry = window[j];
    let step2 = keep(entry) ? Infinity : seenBy[j];
    if (entry.revertedBy !== null) {
      for (const revert of entry.revertedBy) {
        const position = positions.get(revert);
        step2 = Math.max(
          step2,
          position === void 0 ? Infinity : steps[position]
        );
      }
    }
    steps[j] = step2;
    if (step2 === Infinity) {
      if (left && !keep(entry)) {
        left.push(entry);
      }
    } else {
      let bucket = buckets.get(step2);
      if (!bucket) {
        buckets.set(step2, bucket = []);
      }
      bucket.push(entry);
    }
  }
  let segments = plain(text);
  for (let i = 0; i < size; i++) {
    if (window[i].edit !== null) {
      lift(segments, window[i], false);
    }
    const bucket = buckets.get(i);
    if (bucket) {
      segments = fold(segments, new Set(bucket));
    }
  }
  return segments;
}
function replay(log, position, added) {
  refresh(log, position, (entry) => entry === added, added);
  return changeOf(log.segments, added);
}
function refresh(log, position, keep, added) {
  const pinned = pinnedTest(log);
  const k = windowStart(log, checkpointBefore(log, position));
  const left = [];
  const isKept = (entry) => keep(entry) || pinned(entry) || !!log.hold?.entries.has(entry);
  log.segments = rebuild(log, k, isKept, added, left);
  const waiting = new Set(left);
  for (const entry of log.live) {
    entry.live = false;
  }
  log.live = [];
  for (let i = k; i < log.entries.length; i++) {
    const entry = log.entries[i];
    if (isKept(entry) || waiting.has(entry)) {
      entry.live = true;
      log.live.push(entry);
    }
  }
  log.folded.clear();
  for (const [site, entries] of log.sites) {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (!entries[i].live) {
        log.folded.set(site, entries[i].id[0]);
        break;
      }
    }
  }
}

// src/state.ts
var _log2 = /* @__PURE__ */ Symbol.for("EditableState._log");
var _history = /* @__PURE__ */ Symbol.for("EditableState._history");
var _keyer = /* @__PURE__ */ Symbol.for("EditableState._keyer");
var _selection = /* @__PURE__ */ Symbol.for("EditableState._selection");
var _source = /* @__PURE__ */ Symbol.for("EditableState._source");
var _send = /* @__PURE__ */ Symbol.for("EditableState._send");
var _foreign = /* @__PURE__ */ Symbol.for("EditableState._foreign");
var _generation = /* @__PURE__ */ Symbol.for("EditableState._generation");
var _canRevertCache = /* @__PURE__ */ Symbol.for("EditableState._canRevertCache");
var _canRevert = /* @__PURE__ */ Symbol.for("EditableState._canRevert");
var _step = /* @__PURE__ */ Symbol.for("EditableState._step");
var _revert = /* @__PURE__ */ Symbol.for("EditableState._revert");
var _hint = /* @__PURE__ */ Symbol.for("EditableState._hint");
var _author = /* @__PURE__ */ Symbol.for("EditableState._author");
var _share = /* @__PURE__ */ Symbol.for("EditableState._share");
var _shown = /* @__PURE__ */ Symbol.for("EditableState._shown");
var _seq = /* @__PURE__ */ Symbol.for("EditableState._seq");
var _peers = /* @__PURE__ */ Symbol.for("EditableState._peers");
var _held = /* @__PURE__ */ Symbol.for("EditableState._held");
var _early = /* @__PURE__ */ Symbol.for("EditableState._early");
var _announce = /* @__PURE__ */ Symbol.for("EditableState._announce");
var _place = /* @__PURE__ */ Symbol.for("EditableState._place");
var _follow = /* @__PURE__ */ Symbol.for("EditableState._follow");
var _movePeers = /* @__PURE__ */ Symbol.for("EditableState._movePeers");
var _followRemote = /* @__PURE__ */ Symbol.for("EditableState._followRemote");
function selectionRangeFromEdit(edit) {
  const ops = edit.operations();
  let newIndex = 0;
  let start;
  let end;
  for (const op of ops) {
    switch (op.type) {
      case "retain":
        newIndex += op.end - op.start;
        break;
      case "delete":
        if (start === void 0) start = newIndex;
        end = newIndex;
        break;
      case "insert":
        if (start === void 0) start = newIndex;
        newIndex += op.value.length;
        end = newIndex;
        break;
    }
  }
  if (start === void 0) return void 0;
  return { start, end, direction: "none" };
}
function mapIndex(edit, index, after) {
  let oldIndex = 0;
  let newIndex = 0;
  for (const op of edit.operations()) {
    if (op.type === "insert") {
      if (index === oldIndex && !after) {
        return newIndex;
      }
      newIndex += op.value.length;
    } else {
      const length = op.end - op.start;
      if (index < oldIndex + length) {
        return op.type === "retain" ? newIndex + index - oldIndex : newIndex;
      }
      oldIndex += length;
      if (op.type === "retain") {
        newIndex += length;
      }
    }
  }
  return newIndex + index - oldIndex;
}
function mapSelection(selection, edit) {
  if (selection.start === selection.end) {
    const index = mapIndex(edit, selection.start, false);
    return { start: index, end: index, direction: selection.direction };
  }
  const start = mapIndex(edit, selection.start, true);
  const end = Math.max(start, mapIndex(edit, selection.end, false));
  return { start, end, direction: selection.direction };
}
function caretAfter({ parts }) {
  let index;
  let shift = 0;
  for (let i = 0; i < parts.length - 1; i += 3) {
    const deleted = parts[i + 1].length;
    const inserted = parts[i + 2].length;
    if (deleted || inserted) {
      index = parts[i] + shift + inserted;
      shift += inserted - deleted;
    }
  }
  return index === void 0 ? void 0 : { start: index, end: index, direction: "none" };
}
function isSameSelection(a, b) {
  return a && b ? a.start === b.start && a.end === b.end && (a.start === a.end || a.direction === b.direction) : a === b;
}
function isOutdated(log, { id, parents }) {
  const latest = log.version.get(id) ?? 0;
  return latest > 0 && !parents.some(([clock, site]) => site === id ? clock >= latest : clock > latest);
}
function nameStep(group) {
  return group && `${group.id[0]}@${group.id[1]}`;
}
function generateId() {
  return Math.random().toString(36).slice(2, 10);
}
var EditableState = class {
  constructor(options) {
    const saved = options?.saved;
    const snapshot = saved ? saved.snapshot : options?.snapshot;
    const id = saved ? saved.id : options?.id ?? generateId();
    this[_log2] = snapshot ? joinLog(id, snapshot) : createLog(id, options?.value ?? "");
    this[_history] = new EditHistory(options?.undoLimit);
    if (saved) {
      for (const step2 of saved.history) {
        const group = new HistoryGroup(step2.ids, {
          id: step2.id,
          edits: step2.edits,
          edit: step2.edit ? new import_edit5.Edit(step2.edit) : null,
          mark: step2.edit ? 0 : -1,
          skipped: step2.skipped
        });
        if (step2.stack === "current") {
          this[_history].current = group;
        } else if (step2.stack === "undo") {
          this[_history].undoStack.push(group);
        } else {
          this[_history].redoStack.push(group);
        }
      }
    }
    this[_keyer] = new Keyer();
    this[_selection] = void 0;
    this[_source] = null;
    const send = options?.send;
    const author = options?.author;
    const now = options?.now;
    this[_send] = send && ((message, source) => {
      if (author !== void 0) {
        message.author = author;
      }
      if (source !== void 0) {
        message.source = source;
      }
      if (now) {
        message.time = Math.floor(now());
      }
      send(message);
    });
    this[_author] = author;
    this[_share] = options?.share;
    this[_shown] = void 0;
    this[_seq] = 0;
    this[_peers] = /* @__PURE__ */ new Map();
    this[_early] = /* @__PURE__ */ new Map();
    this[_held] = null;
    this[_foreign] = 0;
    this[_generation] = 0;
    this[_canRevertCache] = { generation: -1, results: /* @__PURE__ */ new Map() };
  }
  /** The name of this copy of the document. */
  get id() {
    return this[_log2].id;
  }
  get value() {
    return readValue(this[_log2]);
  }
  get history() {
    return this[_history];
  }
  get keyer() {
    return this[_keyer];
  }
  get selection() {
    return this[_selection];
  }
  get source() {
    return this[_source];
  }
  /**
   * For each copy, the highest clock of the edits from it which this one
   * has. Report it to the others for their calls to `trim()`.
   */
  get version() {
    return Object.fromEntries(this[_log2].version);
  }
  /**
   * A name for the step which undo() would come to first, for an app to
   * keep things of its own by, such as whether the text is as last saved.
   * It stays the same as the step is joined, undone, redone and saved. Right
   * after redo(), it is the step which was redone.
   */
  get undoStep() {
    const { current, undoStack } = this[_history];
    return nameStep(current ?? undoStack[undoStack.length - 1]);
  }
  /**
   * A name for the step which redo() would come to first, like `undoStep`.
   * Right after undo(), it is the step which was undone.
   */
  get redoStep() {
    const { redoStack } = this[_history];
    return nameStep(redoStack[redoStack.length - 1]);
  }
  /**
   * The edits which trim() has discarded, as a version. This copy can take
   * messages from another only if that one had all of these; otherwise,
   * start again from the full history.
   */
  get trimmed() {
    return Object.fromEntries(this[_log2].trimmed);
  }
  /** The number of edits in the log. */
  get size() {
    return countEdits(this[_log2]);
  }
  /**
   * The oldest edit which undo or redo here could still revert, if any.
   * Report it to the other copies with `version`, for their calls to
   * `trim()`: none of them may discard it while this copy may revert it.
   */
  get reach() {
    let reach;
    for (const group of this[_history].groups()) {
      for (const { clock, site } of group.runs) {
        const id = [clock, site];
        if (!reach || compareIds(id, reach) < 0) {
          reach = id;
        }
      }
    }
    return reach;
  }
  /**
   * The other copies which have shared a selection, and where each is now:
   * the selections move with the text around them, and with the edits of the
   * copies they belong to.
   */
  get peers() {
    const peers = [];
    for (const [id, { author, selection }] of this[_peers]) {
      if (selection) {
        peers.push({
          id,
          ...author === void 0 ? {} : { author },
          selection: { ...selection }
        });
      }
    }
    return peers;
  }
  applyEdit(edit, options) {
    let source;
    let recordHistory = true;
    let join = false;
    if (typeof options === "string") {
      source = options;
    } else if (options) {
      source = options.source;
      recordHistory = options.history ?? true;
      join = options.join ?? false;
    }
    edit = edit.normalize();
    this[_generation]++;
    let message;
    if (edit.parts.length > 1) {
      message = addEdit(this[_log2], edit);
    }
    this[_keyer].transform(edit);
    if (message && recordHistory && source !== "history") {
      this[_history].append(edit, message.id, this[_foreign], join);
    } else if (message) {
      this[_foreign]++;
      this[_history].checkpoint();
    }
    this[_selection] = selectionRangeFromEdit(edit);
    this[_movePeers](edit, this.id);
    this[_source] = source ?? null;
    if (message) {
      this[_send]?.(message, source);
    }
  }
  /**
   * Takes a message from another copy of the document, in any order and
   * more than once. Returns the change to the value, or null if there was
   * none: the message had come before, or is waiting for one it depends on,
   * or others had already made its change.
   *
   * Throws a TrimmedError if the message needs edits which `trim()` has
   * discarded, as one from a copy which was forgotten too soon can. This copy
   * then has to start again from a snapshot which has them. Throws another
   * error for a message which no copy could have made. Such a message is
   * dropped, and changes nothing.
   *
   * A message can let in others which were waiting for it. If one of those
   * cannot go in, the rest still do, so when this throws, the value may have
   * changed all the same.
   *
   * The selection moves with the text around it, instead of jumping to the
   * remote change, and the history keeps its place.
   */
  receive(message) {
    if (this[_held]) {
      this[_held].push(message);
      return null;
    }
    let edit = null;
    try {
      receiveMessage(this[_log2], message, ({ id }, step2) => {
        edit = edit ? edit.compose(step2) : step2;
        this[_movePeers](step2, id[1]);
      });
    } finally {
      if (edit) {
        this[_followRemote](edit);
      }
    }
    return edit && caretAfter(edit) ? edit : null;
  }
  /**
   * Holds the messages given to `receive()` until `resume()`, so that only
   * this copy's own edits change the value: for while an IME is
   * composing, when the text on the page cannot change under it. Edits made
   * meanwhile merge with those held as if they had been made at once.
   */
  pause() {
    this[_held] ??= [];
  }
  /**
   * Takes the messages held since `pause()`. Returns the change they made to
   * the value, or null if there was none.
   *
   * Throws what `receive()` throws for any of them, once it has taken the
   * rest, so when this throws, the value may have changed all the same.
   */
  resume() {
    const held = this[_held] ?? [];
    this[_held] = null;
    let change = null;
    let error;
    for (const message of held) {
      try {
        const edit = this.receive(message);
        if (edit) {
          change = change ? change.compose(edit) : edit;
        }
      } catch (err) {
        error = worse(error, err);
      }
    }
    if (error) {
      throw error;
    }
    return change;
  }
  /**
   * Records where the selection is, so that remote edits can move it with
   * the text around it, and shares it with the other copies. Editable calls
   * this as the selection changes. Undefined shows them no selection.
   */
  select(selection) {
    this[_selection] = selection && { ...selection };
    if (selection ? !isSameSelection(selection, this[_shown]) : this[_shown]) {
      this[_shown] = selection ? { ...selection } : null;
      this[_share]?.(this[_announce]());
    }
  }
  /**
   * A copy's selection as this one knows it, this copy's own by default, to
   * send to a copy which has just connected. Undefined if it shows none.
   */
  presence(id = this.id) {
    if (id === this.id) {
      return this[_shown] ? this[_announce]() : void 0;
    }
    const peer = this[_peers].get(id);
    return peer?.selection ? {
      id,
      seq: peer.seq,
      parents: Array.from(this[_log2].heads.values()),
      selection: { ...peer.selection },
      ...peer.author === void 0 ? {} : { author: peer.author }
    } : void 0;
  }
  /**
   * Takes where another copy's selection is, in any order and more than
   * once: only the latest counts. One which comes before an edit its copy had
   * seen waits for it. Returns whether `peers` changed.
   */
  receivePresence(presence) {
    checkPresence(presence);
    const { id, seq, author, selection } = presence;
    const peer = this[_peers].get(id);
    const latest = this[_early].get(id) ?? peer;
    const last = latest?.seq ?? -1;
    if (id === this.id || seq < last || seq === last && !!selection === !!latest?.selection) {
      return false;
    } else if (!selection) {
      this[_early].delete(id);
      this[_peers].set(id, { seq, author, selection });
      return !!peer?.selection;
    }
    return this[_place](presence);
  }
  /**
   * Stops showing where another copy's selection is, for when it has
   * disconnected. Returns the presence which says so, for whoever noticed to
   * send to the others, or undefined if the copy showed none.
   *
   * The copy may come back, and shows again with its next presence. Its edits
   * are still expected, so `trim()` keeps what it may not have seen: when it
   * has left for good, call `forget()` as well.
   */
  removePeer(id) {
    const latest = this[_early].get(id) ?? this[_peers].get(id);
    if (!latest || !(latest.selection || this[_peers].get(id)?.selection)) {
      return void 0;
    }
    const { seq, author } = latest;
    this[_early].delete(id);
    this[_peers].set(id, { seq, author, selection: null });
    return {
      id,
      seq,
      parents: Array.from(this[_log2].heads.values()),
      selection: null,
      ...author === void 0 ? {} : { author }
    };
  }
  setValue(newValue, options) {
    const edit = import_edit5.Edit.diff(this.value, newValue);
    this.applyEdit(edit, options);
  }
  /**
   * Takes back the latest group of this copy's edits, leaving everyone
   * else's in place. Skips groups which have nothing left to take back,
   * such as text which someone else has since deleted. Returns the change to
   * the value, or null if there was nothing to undo.
   */
  undo() {
    return this[_step]("undo");
  }
  /** Takes back the latest undo, in the same way. */
  redo() {
    return this[_step]("redo");
  }
  /**
   * Takes back the given edits, whoever made them, leaving every other in
   * place, as undo does for this copy's own: to reject a change, or to bring
   * back what one deleted. It is a step of its own, which undo() takes back.
   * Returns the change to the value, or null if there was nothing to do.
   *
   * Throws a `TrimmedError` if this copy has trimmed any of them. A copy
   * which has trimmed one that this copy has not cannot take the revert, and
   * has to start again from a snapshot.
   */
  revert(ids) {
    const { trimmed } = this[_log2];
    for (const id of ids) {
      if (id[0] <= (trimmed.get(id[1]) ?? 0)) {
        throw new TrimmedError(id, "cannot be reverted once it is trimmed");
      }
    }
    const result = revertEdits(this[_log2], ids);
    if (!result) {
      return null;
    }
    const { message, edit } = result;
    this[_generation]++;
    this[_history].checkpoint();
    this[_follow](edit);
    this[_history].append(edit, message.id, this[_foreign]);
    this[_history].checkpoint();
    this[_send]?.(message);
    return edit;
  }
  /**
   * The history of the document, for an app to show what it was, and what
   * changed since, by whom. It goes back to what was last trimmed. To keep it
   * up to date, give it the messages which this sends and receives. For more,
   * or to know the times and authors of edits, which a state does not keep,
   * keep the messages yourself, and review a state made from those.
   */
  review() {
    return new Review(this[_log2]);
  }
  /**
   * Whether undo() would change anything. A group whose text others have
   * since taken back has nothing to undo, and doesn't count.
   */
  canUndo() {
    const { current, undoStack } = this[_history];
    return this[_canRevert]("undo", [
      ...current ? [current] : [],
      ...undoStack.slice().reverse()
    ]);
  }
  /** Whether redo() would change anything. */
  canRedo() {
    return this[_canRevert]("redo", this[_history].redoStack.slice().reverse());
  }
  checkpoint() {
    this[_history].checkpoint();
  }
  /**
   * Starts over with a new value and an empty history, as a new document:
   * every copy must reset to the same value. Clocks start again, so messages
   * from before the reset must not reach a copy which has reset, nor the
   * other way around. Give the new document an id of its own, wherever
   * documents are named, with its own connections and its own history.
   */
  reset(value = "") {
    this[_log2] = createLog(this[_log2].id, value);
    this[_generation]++;
    this[_history] = new EditHistory(this[_history].limit);
    this[_keyer] = new Keyer();
    this[_shown] = void 0;
    this[_peers].clear();
    this[_early].clear();
    this[_held] &&= [];
    this[_selection] = void 0;
    this[_source] = "reset";
  }
  /**
   * This copy, with its undo history, as plain data, from which it can be
   * resumed with the `saved` option. Only one copy may resume it.
   */
  save() {
    const { current, undoStack, redoStack } = this[_history];
    const step2 = (group, stack) => ({
      stack,
      id: group.id,
      ids: group.ids,
      edits: group.edits,
      skipped: group.skipped,
      ...group.mark === this[_foreign] && group.edit !== null ? { edit: group.edit.parts.slice() } : {}
    });
    return {
      id: this.id,
      snapshot: this.snapshot(),
      history: [
        ...undoStack.map((group) => step2(group, "undo")),
        ...current ? [step2(current, "current")] : [],
        ...redoStack.map((group) => step2(group, "redo"))
      ]
    };
  }
  /**
   * The document as a base and the messages since, from which a new copy
   * can start with the `snapshot` option. Each part is plain data, which
   * stores as rows: a base for each version trimmed to, and a message for
   * each edit. It holds the log, so call `trim()` first to keep it small.
   */
  snapshot() {
    return snapshotLog(this[_log2]);
  }
  /**
   * The edits which a copy with the given `version` lacks, as messages for
   * it to receive: what to send one which has been away. Throws a
   * TrimmedError if it lacks any which this copy has trimmed. It needs a
   * snapshot from a copy which has them.
   */
  since(version) {
    return messagesSince(this[_log2], version);
  }
  /**
   * Discards the start of the log, which no message still to come can be
   * concurrent with, and which no copy can still revert, to save memory.
   * Messages are still accepted in any order afterwards.
   *
   * `versions` maps the id of each other copy to a `version` it reported,
   * which may be out of date. Every copy of the document must be accounted
   * for, including any which started from a snapshot, either there or by
   * having sent this one an edit. A copy with neither keeps everything from
   * being discarded, so after starting from a snapshot, `forget()` those in
   * its `version` which have left. A copy which has never had company can trim with no
   * versions.
   *
   * An edit can go once each other copy is known to have integrated it: the
   * latest edit received from it had seen it, or it reported a version
   * which includes it, and this copy has integrated every edit that copy
   * had made by then. Any message still to come from it was made after it
   * saw the edit.
   *
   * `reaches` are the `reach` other copies reported with those versions.
   * Nothing from the oldest of them on, or from this copy's own, is
   * discarded. A copy may be able to revert an edit it made since its report:
   * if it reported no reach, count the first edit received from it since as
   * its reach until it reports again. A copy with a revert on its way keeps it in its reach until
   * the revert is in the version it reports.
   *
   * Returns the number of edits discarded.
   */
  trim(versions = {}, reaches = []) {
    let keep = this.reach;
    for (const reach of reaches) {
      if (reach && (!keep || compareIds(reach, keep) < 0)) {
        keep = reach;
      }
    }
    return trimLog(this[_log2], versions, keep);
  }
  /**
   * Stops waiting for a copy which has left for good, so that trim() can
   * discard edits it had not seen. The copy must send nothing more which it
   * made before this one forgot it, and make no new edits.
   */
  forget(id) {
    forgetCopy(this[_log2], id);
    this[_peers].delete(id);
    this[_early].delete(id);
  }
  /** This copy's selection as it is shown to the others, to send to them. */
  [_announce]() {
    this[_seq] = Math.max(this[_seq] + 1, Date.now());
    const shown = this[_shown];
    return {
      id: this.id,
      seq: this[_seq],
      parents: Array.from(this[_log2].heads.values()),
      selection: shown ? { ...shown } : null,
      ...this[_author] === void 0 ? {} : { author: this[_author] }
    };
  }
  /**
   * Puts a peer's selection where it is in this document, or keeps it until
   * the edits its copy had seen are here.
   */
  [_place](presence) {
    const { id, seq, author } = presence;
    const selection = placeSelection(this[_log2], presence);
    if (selection === void 0) {
      this[_early].set(id, presence);
      return false;
    }
    this[_early].delete(id);
    const last = this[_peers].get(id);
    if (selection && last?.selection && isOutdated(this[_log2], presence)) {
      last.seq = seq;
      return false;
    }
    this[_peers].set(id, { seq, author, selection });
    return !isSameSelection(selection, last?.selection ?? null);
  }
  /**
   * Moves every selection the copies share through an edit made by `by`,
   * whose own goes to where the edit was, as everyone can tell it does.
   */
  [_movePeers](edit, by) {
    const move = (id, selection) => (id === by ? caretAfter(edit) : void 0) ?? mapSelection(selection, edit);
    for (const [id, peer] of this[_peers]) {
      if (peer.selection) {
        peer.selection = move(id, peer.selection);
      }
    }
    if (this[_shown]) {
      this[_shown] = move(this.id, this[_shown]);
    }
  }
  /** Follows a change which others have made. */
  [_followRemote](edit) {
    for (const presence of this[_early].values()) {
      this[_place](presence);
    }
    this[_foreign]++;
    this[_generation]++;
    this[_history].checkpoint();
    this[_keyer].transform(edit);
    if (this[_selection]) {
      this[_selection] = mapSelection(this[_selection], edit);
    }
    this[_source] = "remote";
  }
  /** Follows a revert which this copy has made. */
  [_follow](edit) {
    this[_keyer].transform(edit);
    this[_selection] = selectionRangeFromEdit(edit);
    this[_movePeers](edit, this.id);
    this[_source] = "history";
  }
  /** Undoes or redoes a step, and sends the revert which did it. */
  [_step](kind) {
    this[_generation]++;
    let message;
    const edit = this[_history][kind]((group) => {
      const result = this[_revert](group);
      message = result?.message;
      return result && { id: result.message.id, ...result };
    });
    if (message) {
      this[_send]?.(message);
    }
    return edit;
  }
  /**
   * Takes a group back, or forward again, by reverting its edits. Returns
   * null if nothing was left of it to take back.
   */
  [_revert](group) {
    const result = revertEdits(
      this[_log2],
      group.revertible(),
      this[_hint](group)
    );
    if (!result) {
      return null;
    }
    const { message, edit } = result;
    this[_follow](edit);
    return { message, edit, mark: this[_foreign] };
  }
  /**
   * The change which taking a group back or forward makes, if it is known
   * without working it out from the log: nothing from outside the history
   * has changed the value since the group last changed.
   */
  [_hint](group) {
    return group.mark === this[_foreign] && group.edit !== null ? group.edit.invert().normalize() : void 0;
  }
  [_canRevert](kind, groups) {
    const cache = this[_canRevertCache];
    if (cache.generation !== this[_generation]) {
      cache.results.clear();
      cache.generation = this[_generation];
    }
    let result = cache.results.get(kind);
    if (result === void 0) {
      result = groups.some((group) => {
        if (group.skipped) {
          return false;
        }
        const hint = this[_hint](group);
        return hint ? hint.parts.length > 1 : !!reverting(this[_log2], group.revertible());
      });
      cache.results.set(kind, result);
    }
    return result;
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  EditableState,
  Keyer,
  TrimmedError,
  mapSelection,
  selectionRangeFromEdit
});
//# sourceMappingURL=state.cjs.map
