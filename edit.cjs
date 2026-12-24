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

// src/edit.ts
var edit_exports = {};
__export(edit_exports, {
  Edit: () => Edit,
  Subseq: () => subseq_exports
});
module.exports = __toCommonJS(edit_exports);

// src/internal/diff.ts
var MAX_DISTANCE = 400;
var UNSPACED = "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}]";
var WORDS = new RegExp(
  `${UNSPACED}\\p{M}*|(?:(?!${UNSPACED})[\\p{L}\\p{N}\\p{M}_])+|[^\\S\\n]+|[^]`,
  "gu"
);
var LINES = /[^\n]*\n|[^\n]+/g;
function matchText(text1, text2) {
  const lines = matchTokens(text1, text2, LINES);
  const matches = matchWithin(text1, text2, lines);
  const kept = keptLength(matches);
  if (lines.length && kept * 2 < Math.min(text1.length, text2.length)) {
    const words = matchTokens(text1, text2, WORDS);
    if (keptLength(words) > kept) {
      return words;
    }
  }
  return matches;
}
function keptLength(matches) {
  return matches.reduce((sum, [, , length]) => sum + length, 0);
}
function matchWithin(text1, text2, lines) {
  const matches = [];
  const push = (start1, start2, length) => {
    const last = matches[matches.length - 1];
    if (last && last[0] + last[2] === start1 && last[1] + last[2] === start2) {
      last[2] += length;
    } else if (length) {
      matches.push([start1, start2, length]);
    }
  };
  let end1 = 0;
  let end2 = 0;
  const pushWords = (start1, start2) => {
    if (end1 < start1 && end2 < start2) {
      const words = matchTokens(
        text1.slice(end1, start1),
        text2.slice(end2, start2),
        WORDS
      );
      for (const [word1, word2, length] of words) {
        push(end1 + word1, end2 + word2, length);
      }
    }
  };
  for (const [start1, start2, length] of lines) {
    pushWords(start1, start2);
    push(start1, start2, length);
    end1 = start1 + length;
    end2 = start2 + length;
  }
  pushWords(text1.length, text2.length);
  return matches;
}
function matchTokens(text1, text2, pattern) {
  const ids = /* @__PURE__ */ new Map();
  const tokenize = (text) => {
    const tokens = text.match(pattern) || [];
    const values = new Int32Array(tokens.length);
    const starts = new Int32Array(tokens.length + 1);
    for (let i = 0; i < tokens.length; i++) {
      let id = ids.get(tokens[i]);
      if (id === void 0) {
        id = ids.size;
        ids.set(tokens[i], id);
      }
      values[i] = id;
      starts[i + 1] = starts[i] + tokens[i].length;
    }
    return [values, starts];
  };
  const [a, starts1] = tokenize(text1);
  const [b, starts2] = tokenize(text2);
  const matches = [];
  matchRange(a, 0, a.length, b, 0, b.length, ids.size, matches);
  return matches.map(([i, j, length]) => [
    starts1[i],
    starts2[j],
    starts1[i + length] - starts1[i]
  ]);
}
function matchRange(a, start1, end1, b, start2, end2, size, matches) {
  let prefix = 0;
  while (start1 + prefix < end1 && start2 + prefix < end2 && a[start1 + prefix] === b[start2 + prefix]) {
    prefix++;
  }
  if (prefix) {
    matches.push([start1, start2, prefix]);
    start1 += prefix;
    start2 += prefix;
  }
  let suffix = 0;
  while (start1 < end1 - suffix && start2 < end2 - suffix && a[end1 - suffix - 1] === b[end2 - suffix - 1]) {
    suffix++;
  }
  end1 -= suffix;
  end2 -= suffix;
  while (start1 < end1 && start2 < end2) {
    const [found, reached1, reached2] = shortest(
      a,
      start1,
      end1,
      b,
      start2,
      end2
    );
    const anchors = reached1 === end1 && reached2 === end2 ? [] : findAnchors(a, start1, end1, b, start2, end2, size);
    if (anchors.length) {
      for (const [i, j] of anchors) {
        matchRange(a, start1, i, b, start2, j, size, matches);
        matches.push([i, j, 1]);
        start1 = i + 1;
        start2 = j + 1;
      }
    } else {
      for (const match of found) {
        matches.push(match);
      }
      start1 = reached1;
      start2 = reached2;
    }
  }
  if (suffix) {
    matches.push([end1, end2, suffix]);
  }
}
function shortest(a, start1, end1, b, start2, end2) {
  const length1 = end1 - start1;
  const length2 = end2 - start2;
  const max = Math.min(length1 + length2, MAX_DISTANCE);
  const offset = max + 1;
  const reach = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(reach.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = isInsertion(reach, offset, k, d) ? reach[offset + k + 1] : reach[offset + k - 1] + 1;
      let y = x - k;
      while (x < length1 && y < length2 && a[start1 + x] === b[start2 + y]) {
        x++;
        y++;
      }
      reach[offset + k] = x;
      if (x >= length1 && y >= length2) {
        return [backtrack(trace, start1, end1, start2, end2), end1, end2];
      }
    }
  }
  let best1 = 0;
  let best2 = 0;
  for (let k = -max; k <= max; k += 2) {
    const x = reach[offset + k];
    const y = x - k;
    if (x <= length1 && y <= length2 && x + y > best1 + best2) {
      best1 = x;
      best2 = y;
    }
  }
  best1 += start1;
  best2 += start2;
  return [backtrack(trace, start1, best1, start2, best2), best1, best2];
}
function isInsertion(reach, offset, k, d) {
  return k === -d || k !== d && reach[offset + k - 1] < reach[offset + k + 1];
}
function backtrack(trace, start1, end1, start2, end2) {
  const matches = [];
  let x = end1 - start1;
  let y = end2 - start2;
  for (let d = trace.length - 1; d >= 0; d--) {
    const reach = trace[d];
    const offset = d + 1;
    const k = x - y;
    const inserted = isInsertion(reach, offset, k, d);
    const from = d === 0 ? 0 : inserted ? reach[offset + k + 1] : reach[offset + k - 1] + 1;
    if (x > from) {
      matches.push([start1 + from, start2 + from - k, x - from]);
    }
    x = inserted ? from : from - 1;
    y = inserted ? from - k - 1 : from - k;
  }
  return matches.reverse();
}
function findAnchors(a, start1, end1, b, start2, end2, size) {
  const find = (tokens, start, end) => {
    const places2 = new Int32Array(size);
    for (let i = start; i < end; i++) {
      places2[tokens[i]] = places2[tokens[i]] ? -1 : i + 1;
    }
    return places2;
  };
  const places = find(b, start2, end2);
  const own = find(a, start1, end1);
  const pairs = [];
  const tails = [];
  const before = [];
  for (let i = start1; i < end1; i++) {
    const j = places[a[i]] - 1;
    if (own[a[i]] < 0 || j < 0) {
      continue;
    }
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = low + high >> 1;
      if (pairs[tails[mid]][1] < j) {
        low = mid + 1;
      } else {
        high = mid;
      }
    }
    before.push(low ? tails[low - 1] : -1);
    tails[low] = pairs.length;
    pairs.push([i, j]);
  }
  const anchors = [];
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = before[i]) {
    anchors.push(pairs[i]);
  }
  return anchors.reverse();
}

// src/internal/subseq.ts
var subseq_exports = {};
__export(subseq_exports, {
  align: () => align,
  clear: () => clear,
  complement: () => complement,
  contains: () => contains,
  difference: () => difference,
  expand: () => expand,
  fill: () => fill,
  interleave: () => interleave,
  intersection: () => intersection,
  mask: () => mask,
  measure: () => measure,
  pushSegment: () => pushSegment,
  segments: () => segments,
  shrink: () => shrink,
  union: () => union
});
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
function contains(subseq, index) {
  if (index < 0) {
    return false;
  }
  for (let i = 0; i < subseq.length; i++) {
    index -= subseq[i];
    if (index < 0) {
      return i % 2 === 1;
    }
  }
  return false;
}
function clear(subseq) {
  const { length } = measure(subseq);
  return length ? [length] : [];
}
function fill(subseq) {
  const { length } = measure(subseq);
  return length ? [0, length] : [];
}
function complement(subseq) {
  if (!subseq.length) {
    return [];
  }
  return subseq[0] === 0 ? subseq.slice(1) : [0, ...subseq];
}
function segments(subseq) {
  const result = [];
  for (let i = 0; i < subseq.length; i++) {
    if (subseq[i]) {
      result.push([subseq[i], i % 2 === 1]);
    }
  }
  return result;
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
function union(subseq1, subseq2) {
  const result = [];
  for (const [length, included1, included2] of align(subseq1, subseq2)) {
    pushSegment(result, length, included1 || included2);
  }
  return result;
}
function intersection(subseq1, subseq2) {
  const result = [];
  for (const [length, included1, included2] of align(subseq1, subseq2)) {
    pushSegment(result, length, included1 && included2);
  }
  return result;
}
function difference(subseq1, subseq2) {
  const result = [];
  for (const [length, included1, included2] of align(subseq1, subseq2)) {
    pushSegment(result, length, included1 && !included2);
  }
  return result;
}
function shrink(subseq1, subseq2) {
  if (measure(subseq1).length !== measure(subseq2).length) {
    throw new Error("Length mismatch");
  }
  const result = [];
  for (const [length, included1, included2] of align(subseq1, subseq2)) {
    if (!included2) {
      pushSegment(result, length, included1);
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
function interleave(subseq1, subseq2) {
  if (measure(subseq1).excludedLength !== measure(subseq2).excludedLength) {
    throw new Error("Length mismatch");
  }
  const result1 = [];
  const result2 = [];
  for (let i1 = 0, i2 = 0, length1 = 0, length2 = 0, included1 = true, included2 = true; i1 < subseq1.length || i2 < subseq2.length; ) {
    if (length1 === 0 && i1 < subseq1.length) {
      length1 = subseq1[i1++];
      included1 = !included1;
    }
    if (length2 === 0 && i2 < subseq2.length) {
      length2 = subseq2[i2++];
      included2 = !included2;
    }
    if (included1 && included2) {
      pushSegment(result1, length1, true);
      pushSegment(result1, length2, false);
      pushSegment(result2, length1, false);
      pushSegment(result2, length2, true);
      length1 = length2 = 0;
    } else if (included1) {
      pushSegment(result1, length1, true);
      pushSegment(result2, length1, false);
      length1 = 0;
    } else if (included2) {
      pushSegment(result1, length2, false);
      pushSegment(result2, length2, true);
      length2 = 0;
    } else {
      const minLength = Math.min(length1, length2);
      pushSegment(result1, minLength, false);
      pushSegment(result2, minLength, false);
      length1 -= minLength;
      length2 -= minLength;
    }
  }
  return [result1, result2];
}
function mask(subseq1, subseq2) {
  const length2 = measure(subseq2).length;
  const result = [];
  let excludedPos = 0;
  let j = 0, pos2 = 0, included2 = false;
  let remaining2 = subseq2.length > 0 ? subseq2[0] : 0;
  for (let i = 0; i < subseq1.length; i++) {
    const len = subseq1[i];
    if (i % 2 === 0) {
      pushSegment(result, len, false);
      excludedPos += len;
    } else {
      while (pos2 + remaining2 <= excludedPos && j < subseq2.length - 1) {
        pos2 += remaining2;
        j++;
        included2 = j % 2 === 1;
        remaining2 = subseq2[j];
      }
      pushSegment(
        result,
        len,
        excludedPos > 0 && excludedPos < length2 && included2 && pos2 < excludedPos
      );
    }
  }
  return result;
}

// src/internal/parts.ts
function detach(text) {
  return text.length > 1 ? JSON.parse(JSON.stringify(text)) : text;
}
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
function factor(edit) {
  const insertSeq = [];
  const deleteSeq = [];
  let inserted = "";
  let deleted = "";
  const operations = edit.operations();
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    switch (op.type) {
      case "retain": {
        const length = op.end - op.start;
        pushSegment(insertSeq, length, false);
        pushSegment(deleteSeq, length, false);
        break;
      }
      case "delete": {
        const length = op.end - op.start;
        pushSegment(insertSeq, length, false);
        pushSegment(deleteSeq, length, true);
        deleted += op.value;
        break;
      }
      case "insert":
        pushSegment(insertSeq, op.value.length, true);
        inserted += op.value;
        break;
    }
  }
  return [insertSeq, inserted, deleteSeq, deleted];
}
function consolidate(subseq1, text1, subseq2, text2) {
  let i1 = 0;
  let i2 = 0;
  let result = "";
  for (const [length, included1, included2] of align(subseq1, subseq2)) {
    if (included1 && included2) {
      throw new Error("Overlapping subseqs");
    } else if (included1) {
      result += text1.slice(i1, i1 + length);
      i1 += length;
    } else if (included2) {
      result += text2.slice(i2, i2 + length);
      i2 += length;
    }
  }
  return result;
}
function erase(subseq1, str, subseq2) {
  let i = 0;
  let result = "";
  for (const [length, included1, included2] of align(subseq1, subseq2)) {
    if (included1) {
      if (!included2) {
        result += str.slice(i, i + length);
      }
      i += length;
    } else if (included2) {
      throw new Error("Non-overlapping subseqs");
    }
  }
  return result;
}

// src/edit.ts
var Edit = class _Edit {
  constructor(parts) {
    validateEditParts(parts);
    this.parts = parts;
  }
  /** A string which represents a concatenation of all insertions. */
  get inserted() {
    let text = "";
    for (let i = 2; i < this.parts.length; i += 3) {
      const inserted = this.parts[i];
      text += inserted;
    }
    return text;
  }
  /** A string which represents a concatenation of all deletions. */
  get deleted() {
    let text = "";
    for (let i = 1; i < this.parts.length; i += 3) {
      const deleted = this.parts[i];
      text += deleted;
    }
    return text;
  }
  static builder(value = "") {
    let index = 0;
    let inserted = "";
    let deleted = "";
    const insertSeq = [];
    const deleteSeq = [];
    return {
      retain(length) {
        if (value != null && value !== "") {
          length = Math.min(value.length - index, length);
        }
        if (length > 0) {
          index += length;
          pushSegment(insertSeq, length, false);
          pushSegment(deleteSeq, length, false);
        }
        return this;
      },
      delete(length) {
        if (value != null && value !== "") {
          length = Math.min(value.length - index, length);
          deleted += value.slice(index, index + length);
        }
        index += length;
        pushSegment(insertSeq, length, false);
        pushSegment(deleteSeq, length, true);
        return this;
      },
      insert(value2) {
        pushSegment(insertSeq, value2.length, true);
        inserted += value2;
        return this;
      },
      concat(edit) {
        const ops = edit.operations();
        for (const op of ops) {
          switch (op.type) {
            case "delete":
              this.delete(op.end - op.start);
              break;
            case "insert":
              this.insert(op.value);
              break;
            case "retain":
              this.retain(op.end - op.start);
              break;
          }
        }
        if (value != null && index > value.length) {
          throw new RangeError("Edit is longer than original value");
        }
        return this;
      },
      build() {
        if (value != null && index < value.length) {
          pushSegment(insertSeq, value.length - index, false);
          pushSegment(deleteSeq, value.length - index, false);
        }
        return new _Edit(
          synthesize(insertSeq, detach(inserted), deleteSeq, detach(deleted))
        );
      }
    };
  }
  /**
   * Given two strings, this method finds an edit which can be applied to the
   * first string to result in the second.
   *
   * Without a hint, it is the smallest edit by lines and then by words, so
   * that text which stayed the same between two changes is left alone.
   *
   * @param startHint - Where the change was made, for one change in one place,
   * such as typing or pasting. The edit then replaces a single range, even if
   * some of the new text is the same as what it replaced. The hint also
   * disambiguates edits which cannot be inferred by comparing the text alone.
   * For example, inserting "a" into the string "aaaa" to make it "aaaaa" could
   * be an insertion at any index in the string. This value should be the
   * smaller of the start indices of the selection from before and after the
   * edit.
   */
  static diff(text1, text2, startHint) {
    const [prefix, suffix] = commonLengths(text1, text2, startHint);
    const end1 = text1.length - suffix;
    const end2 = text2.length - suffix;
    const single = _Edit.builder(text1).retain(prefix).insert(text2.slice(prefix, end2)).delete(end1 - prefix).retain(suffix).build();
    if (startHint !== void 0 || prefix === end1 || prefix === end2) {
      return single;
    }
    const start = prefix && text1.lastIndexOf("\n", prefix - 1) + 1;
    const newline = text1.indexOf("\n", end1);
    const rest = newline === -1 ? 0 : text1.length - newline - 1;
    const lines1 = text1.slice(start, text1.length - rest);
    const lines2 = text2.slice(start, text2.length - rest);
    const builder = _Edit.builder(text1).retain(start);
    let changed = 0;
    let index1 = 0;
    let index2 = 0;
    for (const [start1, start2, length] of [
      ...matchText(lines1, lines2),
      [lines1.length, lines2.length, 0]
    ]) {
      const deleted = lines1.slice(index1, start1);
      const inserted = lines2.slice(index2, start2);
      const [prefix2, suffix2] = commonLengths(deleted, inserted);
      builder.retain(prefix2).insert(inserted.slice(prefix2, inserted.length - suffix2)).delete(deleted.length - prefix2 - suffix2).retain(suffix2 + length);
      changed += deleted.length + inserted.length - 2 * (prefix2 + suffix2);
      index1 = start1 + length;
      index2 = start2 + length;
    }
    return changed < end1 + end2 - 2 * prefix ? builder.retain(rest).build() : single;
  }
  /**
   * Returns an array of operations, which is more readable than the parts
   * array.
   *
   *   new Edit([0, "old", "new", 3, "", "", 6]).operations();
   *   [
   *     {type: "delete", start: 0, end: 3, value: "old"},
   *     {type: "insert", start: 0, value: "new"},
   *     {type: "retain", start: 3, end: 6},
   *   ]
   *
   * When insertions and deletions happen at the same index, deletions will
   * always appear before insertions in the operations array (deletion-first format).
   */
  operations() {
    const operations = [];
    let currentPos = 0;
    if (this.parts.length === 1) {
      const finalPos2 = this.parts[0];
      if (finalPos2 > 0) {
        operations.push({ type: "retain", start: 0, end: finalPos2 });
      }
      return operations;
    }
    for (let i = 0; i < this.parts.length - 1; i += 3) {
      const position = this.parts[i];
      const deleted = this.parts[i + 1];
      const inserted = this.parts[i + 2];
      if (position > currentPos) {
        operations.push({ type: "retain", start: currentPos, end: position });
      }
      if (deleted) {
        operations.push({
          type: "delete",
          start: position,
          end: position + deleted.length,
          value: deleted
        });
      }
      if (inserted) {
        operations.push({ type: "insert", start: position, value: inserted });
      }
      currentPos = position + deleted.length;
    }
    const finalPos = this.parts[this.parts.length - 1];
    if (finalPos > currentPos) {
      operations.push({ type: "retain", start: currentPos, end: finalPos });
    }
    return operations;
  }
  apply(text) {
    let result = "";
    let sourcePos = 0;
    const operations = this.operations();
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      switch (op.type) {
        case "retain":
          result += text.slice(sourcePos, sourcePos + (op.end - op.start));
          sourcePos += op.end - op.start;
          break;
        case "delete":
          sourcePos += op.end - op.start;
          break;
        case "insert":
          result += op.value;
          break;
      }
    }
    return result;
  }
  /** Composes two consecutive edits. */
  compose(that) {
    const factoredA = factor(this);
    const factoredB = factor(that);
    let [insertSeqA, insertedA, deleteSeqA] = factoredA;
    let [insertSeqB, , deleteSeqB, deletedB] = factoredB;
    const deletedA = factoredA[3];
    const insertedB = factoredB[1];
    deleteSeqA = expand(deleteSeqA, insertSeqA);
    deleteSeqB = expand(deleteSeqB, deleteSeqA);
    [deleteSeqA, insertSeqB] = interleave(deleteSeqA, insertSeqB);
    deleteSeqB = expand(deleteSeqB, insertSeqB);
    insertSeqA = expand(insertSeqA, insertSeqB);
    {
      const toggleSeq = intersection(insertSeqA, deleteSeqB);
      if (measure(toggleSeq).includedLength) {
        deleteSeqA = shrink(deleteSeqA, toggleSeq);
        insertedA = erase(insertSeqA, insertedA, toggleSeq);
        insertSeqA = shrink(insertSeqA, toggleSeq);
        deletedB = erase(deleteSeqB, deletedB, toggleSeq);
        deleteSeqB = shrink(deleteSeqB, toggleSeq);
        insertSeqB = shrink(insertSeqB, toggleSeq);
      }
    }
    const insertSeq = union(insertSeqA, insertSeqB);
    const inserted = consolidate(insertSeqA, insertedA, insertSeqB, insertedB);
    const deleteSeq = shrink(union(deleteSeqA, deleteSeqB), insertSeq);
    const deleted = consolidate(deleteSeqA, deletedA, deleteSeqB, deletedB);
    return new _Edit(
      synthesize(insertSeq, inserted, deleteSeq, deleted)
    ).normalize();
  }
  invert() {
    const [factoredInsertSeq, inserted, factoredDeleteSeq, deleted] = factor(this);
    const deleteSeq = expand(factoredDeleteSeq, factoredInsertSeq);
    const insertSeq = shrink(factoredInsertSeq, deleteSeq);
    return new _Edit(synthesize(deleteSeq, deleted, insertSeq, inserted));
  }
  /**
   * Transforms two concurrent edits against the same base document.
   *
   * Given edits A and B both applicable to the same document s0, returns
   * [A', B'] such that:
   *   B'.apply(A.apply(s0)) === A'.apply(B.apply(s0))
   *
   * A' is A adjusted to apply after B has been applied.
   * B' is B adjusted to apply after A has been applied.
   *
   * When both edits insert at the same position, `this` (A) gets left
   * priority (its insertion appears first in the converged result).
   *
   * Insertions are never dropped: text inserted inside a range which the
   * other edit deletes survives, and the deletion is split around it.
   *
   * This is correct for two parties, such as a client and a server which
   * orders every edit. It is not enough for three or more peers which
   * exchange edits directly; use EditableState for that.
   */
  transform(that) {
    const [insertSeqL, insertedL, deleteSeqL, deletedL] = factor(this);
    const [insertSeqR, insertedR, deleteSeqR, deletedR] = factor(that);
    const [insertSeqL2, insertSeqR2] = interleave(insertSeqL, insertSeqR);
    const insertSeqUnion = union(insertSeqL2, insertSeqR2);
    const deleteSeqL1 = expand(deleteSeqL, insertSeqUnion);
    const deleteSeqR1 = expand(deleteSeqR, insertSeqUnion);
    const deleteOnlyL = difference(deleteSeqL1, deleteSeqR1);
    const deleteOnlyR = difference(deleteSeqR1, deleteSeqL1);
    const deleteOverlap = intersection(deleteSeqL, deleteSeqR);
    const deletedL1 = erase(deleteSeqL, deletedL, deleteOverlap);
    const deletedR1 = erase(deleteSeqR, deletedR, deleteOverlap);
    const insertSeqL3 = shrink(insertSeqL2, deleteSeqR1);
    const deleteOnlyL1 = shrink(deleteOnlyL, deleteSeqR1);
    const deleteSeqL2 = shrink(deleteOnlyL1, insertSeqL3);
    const insertSeqR3 = shrink(insertSeqR2, deleteSeqL1);
    const deleteOnlyR1 = shrink(deleteOnlyR, deleteSeqL1);
    const deleteSeqR2 = shrink(deleteOnlyR1, insertSeqR3);
    const resultL = new _Edit(
      synthesize(insertSeqL3, insertedL, deleteSeqL2, deletedL1)
    ).normalize();
    const resultR = new _Edit(
      synthesize(insertSeqR3, insertedR, deleteSeqR2, deletedR1)
    ).normalize();
    return [resultL, resultR];
  }
  normalize() {
    const insertSeq = [];
    const deleteSeq = [];
    let inserted = "";
    let deleted = "";
    let insertion;
    const operations = this.operations();
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      switch (op.type) {
        case "insert": {
          insertion = op.value;
          break;
        }
        case "retain": {
          if (insertion !== void 0) {
            pushSegment(insertSeq, insertion.length, true);
            inserted += insertion;
            insertion = void 0;
          }
          pushSegment(insertSeq, op.end - op.start, false);
          pushSegment(deleteSeq, op.end - op.start, false);
          break;
        }
        case "delete": {
          const length = op.end - op.start;
          const deletion = op.value;
          let prefix = 0;
          let suffix = 0;
          if (insertion !== void 0) {
            if (insertion === deletion) {
              prefix = deletion.length;
            } else {
              prefix = commonPrefixLength(insertion, deletion);
              const insertionRemainder = insertion.slice(prefix);
              const deletionRemainder = deletion.slice(prefix);
              suffix = commonSuffixLength(
                insertionRemainder,
                deletionRemainder
              );
            }
            pushSegment(insertSeq, prefix, false);
            pushSegment(insertSeq, insertion.length - prefix - suffix, true);
            inserted += insertion.slice(prefix, insertion.length - suffix);
          }
          deleted += deletion.slice(prefix, deletion.length - suffix);
          pushSegment(deleteSeq, prefix, false);
          pushSegment(deleteSeq, length - prefix - suffix, true);
          pushSegment(deleteSeq, suffix, false);
          pushSegment(insertSeq, length - prefix - suffix, false);
          pushSegment(insertSeq, suffix, false);
          insertion = void 0;
          break;
        }
      }
    }
    if (insertion !== void 0) {
      pushSegment(insertSeq, insertion.length, true);
      inserted += insertion;
    }
    const result = new _Edit(
      synthesize(insertSeq, inserted, deleteSeq, deleted)
    );
    if (result.parts.length <= 1) {
      return result;
    }
    const compactedParts = [];
    for (let i = 0; i < result.parts.length - 1; i += 3) {
      const position = result.parts[i];
      const deleted2 = result.parts[i + 1];
      const inserted2 = result.parts[i + 2];
      if (deleted2 && inserted2) {
        const prefixLen = commonPrefixLength(deleted2, inserted2);
        const deletedRemainder = deleted2.slice(prefixLen);
        const insertedRemainder = inserted2.slice(prefixLen);
        const suffixLen = commonSuffixLength(
          deletedRemainder,
          insertedRemainder
        );
        if (prefixLen > 0 || suffixLen > 0) {
          const optimizedDeleted = deleted2.slice(
            prefixLen,
            deleted2.length - suffixLen
          );
          const optimizedInserted = inserted2.slice(
            prefixLen,
            inserted2.length - suffixLen
          );
          const optimizedPosition = position + prefixLen;
          if (optimizedDeleted || optimizedInserted) {
            compactedParts.push(
              optimizedPosition,
              optimizedDeleted,
              optimizedInserted
            );
          }
        } else {
          compactedParts.push(position, deleted2, inserted2);
        }
      } else {
        compactedParts.push(position, deleted2, inserted2);
      }
    }
    compactedParts.push(result.parts[result.parts.length - 1]);
    return new _Edit(compactedParts);
  }
  hasChangesBetween(start, end) {
    const ops = this.operations();
    for (const op of ops) {
      switch (op.type) {
        case "delete": {
          if (start <= op.start && op.start <= end || start <= op.end && op.end <= end) {
            return true;
          }
          break;
        }
        case "insert": {
          if (start <= op.start && op.start <= end) {
            return true;
          }
          break;
        }
      }
    }
    return false;
  }
};
function isHighSurrogate(code) {
  return code >= 55296 && code <= 56319;
}
function isLowSurrogate(code) {
  return code >= 56320 && code <= 57343;
}
function commonLengths(text1, text2, startHint) {
  let prefix = commonPrefixLength(text1, text2);
  let suffix = commonSuffixLength(text1, text2);
  if (prefix + suffix > Math.min(text1.length, text2.length)) {
    if (startHint != null && startHint >= 0) {
      prefix = Math.min(prefix, startHint);
      if (prefix > 0 && isHighSurrogate(text1.charCodeAt(prefix - 1))) {
        prefix--;
      }
    }
    suffix = commonSuffixLength(text1.slice(prefix), text2.slice(prefix));
  }
  return [prefix, suffix];
}
function commonPrefixLength(text1, text2) {
  let min = 0;
  let max = Math.min(text1.length, text2.length);
  let mid = max;
  while (min < mid) {
    if (text1.slice(min, mid) === text2.slice(min, mid)) {
      min = mid;
    } else {
      max = mid;
    }
    mid = Math.floor((max - min) / 2 + min);
  }
  if (mid > 0 && isHighSurrogate(text1.charCodeAt(mid - 1))) {
    mid--;
  }
  return mid;
}
function commonSuffixLength(text1, text2) {
  let min = 0;
  let max = Math.min(text1.length, text2.length);
  let mid = max;
  while (min < mid) {
    if (text1.slice(text1.length - mid, text1.length - min) === text2.slice(text2.length - mid, text2.length - min)) {
      min = mid;
    } else {
      max = mid;
    }
    mid = Math.floor((max - min) / 2 + min);
  }
  if (mid > 0 && isLowSurrogate(text1.charCodeAt(text1.length - mid))) {
    mid--;
  }
  return mid;
}
function validateEditParts(parts) {
  if (parts.length === 0) {
    throw new Error("Edit parts cannot be empty");
  }
  if (parts.length !== 1 && (parts.length - 1) % 3 !== 0) {
    throw new Error(
      `Edit parts length ${parts.length} is invalid - must be 1 or (operations * 3 + 1)`
    );
  }
  if (parts.length === 1) {
    if (typeof parts[0] !== "number") {
      throw new Error("Single-element edit must be a number (final position)");
    }
    if (parts[0] < 0) {
      throw new Error("Final position cannot be negative");
    }
    return;
  }
  const finalPos = parts[parts.length - 1];
  if (typeof finalPos !== "number") {
    throw new Error("Final position must be a number");
  }
  if (finalPos < 0) {
    throw new Error("Final position cannot be negative");
  }
  let previousPos = -1;
  for (let i = 0; i < parts.length - 1; i += 3) {
    const position = parts[i];
    const deleted = parts[i + 1];
    const inserted = parts[i + 2];
    if (typeof position !== "number") {
      throw new Error(
        `Position at index ${i} must be a number, got ${typeof position}`
      );
    }
    if (typeof deleted !== "string") {
      throw new Error(
        `Deleted at index ${i + 1} must be a string, got ${typeof deleted}`
      );
    }
    if (typeof inserted !== "string") {
      throw new Error(
        `Inserted at index ${i + 2} must be a string, got ${typeof inserted}`
      );
    }
    if (position < 0) {
      throw new Error(`Position ${position} at index ${i} cannot be negative`);
    }
    if (position <= previousPos) {
      throw new Error(
        `Position ${position} at index ${i} must be > previous end position ${previousPos}`
      );
    }
    const deletionEnd = position + deleted.length;
    const nextIndex = i + 3;
    if (nextIndex < parts.length - 1) {
      const nextPos = parts[nextIndex];
      if (deletionEnd > nextPos) {
        throw new Error(
          `Deletion at position ${position} extends to ${deletionEnd}, exceeding next position ${nextPos}`
        );
      }
    } else {
      if (deletionEnd > finalPos) {
        throw new Error(
          `Deletion at position ${position} extends to ${deletionEnd}, exceeding final position ${finalPos}`
        );
      }
    }
    previousPos = deletionEnd;
  }
  if (previousPos > finalPos) {
    throw new Error(
      `Operations extend to position ${previousPos}, exceeding final position ${finalPos}`
    );
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  Edit,
  Subseq
});
//# sourceMappingURL=edit.cjs.map
