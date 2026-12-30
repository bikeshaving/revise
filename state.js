/// <reference types="./state.d.ts" />
import {
  pushSegment,
  synthesize
} from "./_chunks/chunk-D5HUP3DQ.js";
import {
  TrimmedError,
  checkMessage,
  checkPresence,
  clockIn,
  compareIds,
  decodeMessages,
  encodeMessages
} from "./_chunks/chunk-7Q2ZAXOD.js";
import "./_chunks/chunk-OPWXX2U5.js";

// src/state.ts
import { Edit as Edit3 } from "./edit.js";

// src/internal/history.ts
import { Edit } from "./edit.js";
var _join = /* @__PURE__ */ Symbol.for("EditHistory._join");
function compact(edit) {
  return new Edit(JSON.parse(JSON.stringify(edit.parts)));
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
import { Edit as Edit2 } from "./edit.js";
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
  const operations = new Edit2(entry.edit).operations();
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
  return new Edit2(synthesize(insertSeq, inserted, deleteSeq, deleted));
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
  return new Edit2(synthesize(insertSeq, inserted, deleteSeq, deleted));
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
    let changes = applied.map((parts) => new Edit2(parts));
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
    edit ? new Edit2(edit).parts : null,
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
    change = new Edit2(entry.edit);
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
    text = unapply(new Edit2(log.order[log.order.length - i].applied), text);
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
          edit: step2.edit ? new Edit3(step2.edit) : null,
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
    const edit = Edit3.diff(this.value, newValue);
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
export {
  EditableState,
  Keyer,
  TrimmedError,
  mapSelection,
  selectionRangeFromEdit
};
//# sourceMappingURL=state.js.map
