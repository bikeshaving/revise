# Revise.js

Revise is a JavaScript library for building rich-text editors on top of
[`contenteditable`](https://developer.mozilla.org/en-US/docs/Web/HTML/Global_attributes/contenteditable).
It provides low-level foundations — a custom element, an edit data structure,
a keyed reconciler, and a state coordinator — so that any framework can build
editing experiences without fighting the DOM.

```
npm install @b9g/revise@next
```

## Status

0.2 is in beta, and this describes it. Its API may change from one beta to
the next, collaboration and the binary format most of all, so depend on an
exact version. `npm install @b9g/revise` installs 0.1, which has
[its own README](https://github.com/bikeshaving/revise/tree/v0.1.7#readme).
Recommended for developers who aren’t afraid of stepping through DOM code in
a debugger.

## Quick Start

Register the custom element, create an `EditableState`, and render keyed lines
inside a `<content-area>`:

```js
import {ContentAreaElement} from "@b9g/revise/contentarea.js";
import {EditableState} from "@b9g/revise/state.js";

customElements.define("content-area", ContentAreaElement);

const state = new EditableState({value: "Hello World!\n"});
```

When `<content-area>` detects a user edit, it fires a `contentchange` event
with an `Edit` object describing the change. Prevent the default DOM mutation,
apply the edit to state, then re-render:

```js
area.addEventListener("contentchange", (ev) => {
  const {edit, source} = ev.detail;
  if (source === "render") return; // ignore our own re-renders

  const selection = area.getSelectionRange();
  ev.preventDefault();
  state.applyEdit(edit);
  // Re-render your UI from state.value, then restore selection
});
```

After re-rendering, mark the DOM update so the next `contentchange` is tagged
as a render (not a user edit), and restore the cursor:

```js
area.source("render");
area.setSelectionRange(sel.start, sel.end, sel.direction);
```

Use `state.keyer.keyAt(index)` to get stable keys for each line so your
framework can reconcile DOM nodes efficiently:

```js
const lines = state.value.split("\n");
let cursor = 0;
for (const line of lines) {
  const key = state.keyer.keyAt(cursor);
  cursor += line.length + 1;
  // render <div key={key}>{line || <br/>}</div>
}
```

Undo/redo is built in:

```js
state.undo(); // returns the Edit it made, or null if there was nothing to undo
state.redo();
state.checkpoint(); // break the current edit group (e.g. on cursor move)
```

See the [live demos](https://bikeshaving.github.io/revise/) for complete
examples with syntax highlighting, rainbow text, and social highlighting.

## Modules

### `@b9g/revise/contentarea.js`

**`ContentAreaElement`** — A custom element (`<content-area>`) with an API
modeled after
[`HTMLTextAreaElement`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLTextAreaElement).
Wraps a `contenteditable` element and translates DOM mutations into `Edit`
objects.

- `value: string` — The text content of the element.
- `selectionStart: number`
- `selectionEnd: number`
- `selectionDirection: SelectionDirection`
- `getSelectionRange(): SelectionRange`
- `setSelectionRange(start, end, direction?): void`
- `composing: boolean` — Whether the user is composing text with an input
  method editor (IME). The change arrives as one `contentchange` when they
  are done; changing the DOM or the selection before then cuts the composition
  short.
- `indexAt(node, offset): number` — Convert a DOM position to a text index.
- `nodeOffsetAt(index): [Node | null, number]` — Convert a text index to a DOM position.
- `source(name): boolean` — Tag the next DOM mutation cycle so `contentchange` events include a `source` property. Returns `true` if content changed.

**`ContentEvent`** — The event dispatched on `contentchange`. `event.detail`
contains `{edit: Edit, source: string | null}`. Call `event.preventDefault()`
to revert the DOM mutation and apply the edit to your own state instead.

### `@b9g/revise/edit.js`

**`Edit`** — A compact, composable data structure for representing changes to
strings.

- `apply(text): string` — Apply the edit to a string.
- `invert(): Edit` — Return the inverse edit (for undo).
- `compose(that): Edit` — Compose two sequential edits into one.
- `transform(that): [Edit, Edit]` — Transform two concurrent edits so that each
  can be applied after the other. When both insert at the same position, the
  insertion from `this` goes first. Text inserted inside a range which the
  other edit deletes is kept. This is enough for two parties, such as a client
  and a server which orders every edit; for anything else, use `EditableState`.
- `normalize(): Edit` — Normalize the edit (remove no-ops).
- `operations(): Array<Operation>` — Get the list of retain/insert/delete operations.
- `hasChangesBetween(start, end): boolean`
- `Edit.diff(text1, text2, hint?): Edit` — Compute the smallest edit
  between two strings, by lines and then by words. With a hint, which is where
  the selection was, the edit replaces a single range, as typing and pasting do.
- `Edit.builder(value): EditBuilder` — Create a builder for constructing edits operation-by-operation.

**`EditBuilder`** — Fluent builder for constructing edits:
`insert(value)`, `retain(length)`, `delete(length)`, `concat(edit)`, `build()`.

### `@b9g/revise/state.js`

**`EditableState`** — A framework-agnostic state coordinator that ties
together value, keyer, history, and selection.

- `value: string` — The current text.
- `keyer: Keyer` — The keyer for stable line keys.
- `history: EditHistory` — Which edits undo and redo take back, as groups of
  edit ids. The state drives it; you rarely need it directly.
- `selection: SelectionRange | undefined` — Selection computed from the last edit.
- `applyEdit(edit, options?): void` — Apply an edit, updating value/keyer/history/selection.
  With `{join: true}`, undo takes it back along with the last step: for an app
  which decides where its own steps end, whatever happens in between.
- `setValue(newValue, options?): void` — Set a new value by diffing against the current value.
- `undo(): Edit | null` — Undo the last edit group. Returns the change it
  made, for moving marks of your own, or null if there was nothing to undo.
- `redo(): Edit | null` — Redo the last undone edit group, likewise.
- `undoStep`, `redoStep: string | undefined` — Names for the steps which undo
  and redo would come to first, which stay the same as steps are joined,
  undone, redone and saved.
- `canUndo(): boolean`
- `canRedo(): boolean`
- `checkpoint(): void` — Break the current edit group.
- `reset(value?): void` — Reset all state.
- `undoLimit: number` — An option: the most steps of undo to keep. All of
  them, unless given. Change it later as `history.limit`.

**`Keyer`** — Assigns stable integer keys to text positions and keeps them in
sync as edits are applied. An `EditableState` has one; make your own if you
hold the text some other way.

- `keyAt(index): number` — Get or create a stable key for a text position.
- `transform(edit): void` — Update all key positions after an edit.

#### Collaboration

Every `EditableState` is a copy of its document which can be kept in sync
with other copies by exchanging messages. Each local edit produces one small
message, which is sent once. Messages may arrive in any order and more than
once, and copies which have received the same messages hold the same text.
When people type at the same place before seeing each other's text, what
each one typed stays together.
How messages travel is up to you: a server which relays them holds a copy
like any other, and so does each peer in a network without one.

```js
const state = new EditableState({
  value: "hello",
  id: "alice",
  send: (message) => socket.send(JSON.stringify(message)),
});

socket.onmessage = (event) => state.receive(JSON.parse(event.data));
```

- `id: string` — A name for this copy which no other copy of the document
  uses. Pass it as an option, ideally one handed out by a server; otherwise
  one is generated. Every copy must start from the same `value`.
- `author: string` and `now: () => number` — Options which stamp each
  message this copy sends with its `author`, and with the `time` from
  `now()`, such as `Date.now`. Both are off unless given. Keystroke timing
  is good evidence of how a document was written, and also says a good deal
  about who is typing.
- `receive(message): Edit | null` — Apply an edit from another copy. Returns
  the change it made to this one, or null if it made none. Throws a
  `TrimmedError` for one which needs edits that `trim()` discarded, and
  another error for one which no copy could have made, which it drops. If
  the message lets in others which were waiting, and one of those can't go
  in, the rest still do before it throws. The selection moves with the text
  around it instead of jumping to the remote change.
- `select(selection)` — Record where the selection is, so that remote edits
  move it from there. `Editable` from `@b9g/crankeditable` does this for
  you; call it yourself if you render the document another way.
- `pause()` and `resume(): Edit | null` — Hold the edits received in between,
  so that the text stays as it is while an IME is composing.
  `Editable` does this for you. If any of them can't go in, `resume()` takes
  the rest and then throws. If you render the document another way, leave
  the page and its selection alone while `area.composing` is true.
- `undo()` and `redo()` take back this copy's own edits where that text is
  now, and leave everyone else's in place. Undo sends a revert, which every
  copy applies: what the edits inserted is hidden, and what they deleted
  comes back in its place, unless someone else deleted it too. Redo reverts
  the revert. A group with nothing left to undo, such as text someone else
  has since deleted, is skipped.
- `reset(value)` starts a new document, so every copy must reset to the same
  value. Clocks start again, so messages from before must not reach a copy
  which has reset. Where documents have ids, give the new one its own, along
  with its own connections and its own history.

A `StateMessage` is `{id, parents, edit}`: the id of the edit, the ids of
the latest edits its author had seen, and the parts of a plain `Edit`. A
revert is `{id, parents, revert}`, with the ids of the edits it reverts. Both
are safe to send as JSON. An id is `[clock, copy]`, and a message's clock is
always one more than the highest of its parents', or 1 with none; `receive`
throws for a message which breaks this. A message may also carry `time`,
`author` and `source`, for a history of who did what, when and how. The
`source` is the one given to `applyEdit`: `Editable` gives `type`, `paste`,
`drop`, `cut`, `compose` or `replace`, from the browser's input events.
Copies pass these on without checking or keeping them.

**Presence.** Copies can show where each other's carets and selections are.
Selections are sent beside the edits, and are not part of the document or
its history:

```js
const state = new EditableState({
  id: "alice",
  send: (message) => socket.send(JSON.stringify({message})),
  share: (presence) => socket.send(JSON.stringify({presence})),
});

socket.onmessage = (event) => {
  const {message, presence} = JSON.parse(event.data);
  if (message) state.receive(message);
  if (presence) state.receivePresence(presence);
  // Draw state.peers over the text.
};
```

- `share: (presence) => void` — An option, called when this copy's selection
  moves, as `select()` records it. Typing moves the caret in every copy
  without it, so it is not called for each keystroke.
- `peers: Peer[]` — The other copies which show a selection, as `{id,
  author?, selection}`. Each selection is in this copy's text, and moves with
  it as edits arrive.
- `receivePresence(presence): boolean` — Take a presence from another copy.
  Returns whether `peers` changed. A selection is for the text its copy had, so
  it is placed among the edits that copy had not seen, and one which
  comes before edits it needs waits for them.
- `presence(id?)` — The presence of this copy, or of another by its id, to
  send to a copy which has just connected.
- `select(undefined)` shows the others no selection.

- `removePeer(id)` — Stops showing a copy which has disconnected. Returns the
  presence which says so, for whoever noticed to send to the others. It shows
  again if it comes back.

Names and colors are up to you: look them up by `id` or `author`.

**Trimming and joining.** A state keeps a log of edits so that it can place
edits which arrive late, and undo old ones. Once no message still to come
can be concurrent with the start of the log, and no copy's undo can still
reach it, that part can go:

- `version: StateVersion` — For each copy, the highest clock of its edits
  which this one has, such as `{alice: 12, bob: 9}`. Safe to send as JSON.
- `trim(versions?): number` — Discards the start of the log which every
  other copy is known to have, and which undo and redo can no longer take
  back, and returns how many edits it discarded. Undo keeps every step unless
  `undoLimit` says otherwise, and then little can go while people edit. `versions` maps each other
  copy's id to a version it reported, which may be out of date. A copy which
  has sent this one an edit needs no report; the latest edit received from it
  says what it had seen. Every copy of the document must be accounted for one
  way or the other, or nothing is discarded, including those in the `version`
  of a snapshot this one started from: `forget()` those which have left. A state which has never had
  company can trim with no versions.
- `TrimmedError` — What `receive()` throws for an edit made before some of
  what was trimmed, such as one made offline by someone who was forgotten too
  soon. The copy has to start again from a snapshot which has those edits, so
  something, such as a server, should keep the whole history.
- `since(version): StateMessage[]` — The edits which a copy with that `version`
  lacks, to send one which has been away. Throws a `TrimmedError` if this copy
  has trimmed any of them.
- `snapshot(): StateSnapshot` — The document as `{base, trimmed, heads, messages}`:
  the text with exactly the trimmed edits, which is the same for every copy
  trimmed to that version, and every other edit as the message which carried
  it. It is plain data, which stores as rows: a base for each version trimmed
  to, and a message for each edit. The `snapshot` option starts a new copy
  from it, by taking the messages in turn. The others must account for the
  new copy in `trim()` from then on.

```js
// Each copy shares its version now and then, for instance with messages.
alice.trim({bob: bobVersion});
// A new copy joins from anyone's snapshot.
const carol = new EditableState({id: "carol", snapshot: alice.snapshot()});
```

**Saving and resuming.** `save(): SavedState` returns this copy with its undo
history as plain data: `{id, snapshot, history}`, where each step of the
history is a row, `{stack, ids, edits, skipped, edit?}`, which refers to
messages by id. The `saved` option resumes the copy from it, history and
all, so that undo and redo carry on after a reload. A save is one copy: it
keeps the id, so only one copy may resume it, or two would share an id. To
start another copy, use `snapshot()` instead.

- `forget(id)` — Stops waiting for a copy which has left for good, so that
  `trim()` can discard what it had not seen. That copy must send nothing
  more; if it comes back, it should start again from a snapshot.

A copy which leaves without being forgotten keeps the others from trimming
what it had not seen, so a long-lived document needs to agree on who is
still taking part, for instance with a server which forgets clients that
stay away too long.

**Reviewing history.** The log can say what the document was, who typed each
part of it, and what changed:

- `review(): Review` — Replays the history. `read(version)` is the text as of a
  version, and `compare(from?, to?)` is the text of two versions in runs, each
  with whether it was inserted or deleted, the edit which typed it, and the
  edits which made the change. `receive(message)` keeps it up to date.
- `revert(ids): Edit | null` — Takes back any edits, whoever made them, as a
  new edit which undo can take back: `state.revert(span.by)` rejects a change.

**A server.** [`examples/server`](examples/server) is a WebSocket server for
any number of documents, with a client page. Run it with
`npm run example:server` and open http://localhost:3000 in several windows.
Only this machine can connect, as there is no sign-in. To try it from a phone
on a network you trust, set `HOST=0.0.0.0`.

- "Review changes" compares any two points of the history: what changed, by
  whom, with a button to reject each change. `changes.ts` groups the edits
  into changes.
- New clients join from a snapshot. Clients which reconnect are sent what
  they missed and resend what they made offline. Everyone sees where the
  others are.
- Every edit is kept for good, in SQLite through
  [ZenDB](https://github.com/bikeshaving/zen). An edit is saved before anyone
  else sees it and before its author is told the server has it, so a server
  which is killed loses nothing that anyone saw.
- A snapshot saves reading the whole history again when a document is next
  opened. The server trims its log, forgets clients which stay away too long,
  and lets go of documents nobody has open.
- Edits travel, and are stored, in the binary format below, and the server
  signs checkpoints into the history (see Provenance, below).
  `bun examples/server/verify.ts http://localhost:3000/d/demo/` checks one.

### `@b9g/revise/format.js`

A compact binary format for messages. A stream is a version byte and then
messages, each encoded against the ones before it: a keystroke which
follows the same copy's last keystroke takes one byte and its text, so
typing comes to two or three bytes a keystroke, where JSON takes about
seventy. Text is WTF-8, so any string survives. Clocks are never written,
since the parents determine them, and a message alone has exactly one
encoding, which can be hashed or signed. Time and author are written only
when they change. [docs/format.md](docs/format.md) specifies the format.

Because each message depends on the ones before it, a stream must be read
whole and in order, as over a WebSocket or from a file which is only
appended to. Use one stream for each connection, in each direction, and
start a new one with each connection. Messages which may arrive in any
order should each be a stream of their own (about 30 bytes for a
keystroke).

```js
import {MessageDecoder, MessageEncoder} from "@b9g/revise/format.js";

const encoder = new MessageEncoder();
const state = new EditableState({
  id: "alice",
  send: (message) => socket.send(encoder.encode(message)),
});

const decoder = new MessageDecoder();
socket.binaryType = "arraybuffer";
socket.onmessage = (event) => {
  for (const message of decoder.decode(new Uint8Array(event.data))) {
    state.receive(message);
  }
};
```

- `new MessageEncoder()` — `encode(messages): Uint8Array` takes a message
  or several, and returns the bytes which follow those it returned before;
  the first bytes start with the version. If a message cannot be encoded,
  it throws and the stream is left as it was.
- `new MessageDecoder()` — `decode(bytes): StateMessage[]` takes the stream
  in pieces of any size, and returns the messages each piece completes.
  `buffered` is how many bytes it holds of a message still to finish. It
  throws a `FormatError` for bytes which are not a valid stream, after which
  it cannot go on.
- `encodeMessages(messages)` and `decodeMessages(bytes)` — A whole stream at
  once.
- `encoder.encodeHeader()` — The bytes to start a file with, such as
  `essay.md.edits`, before any messages. They hold a signature which tells
  what the file is and shows some kinds of damage. Decoders read streams
  with or without it.
- `encoder.encodeCheckpoint(checkpoint)` writes a checkpoint into a stream,
  and `new MessageDecoder({onCheckpoint})` calls `onCheckpoint(checkpoint,
  messagesBefore)` for each one it reads. Readers without it skip them.
- `encoder.encodePresence(presence)` and `new MessageDecoder({onPresence})`
  do the same for presences, in about 20 bytes each. Send them on a
  connection, and leave them out of a stored history.

#### Provenance

A document's history is evidence of how it was written: every edit, deleted
text included, with when it was made and how (typed, pasted, autocorrected).
Text that someone pasted or generated arrives in large chunks, all at once;
text that someone wrote is typed, revised and reordered over hours. The
times and sources come from the clients, so they are claims. Checkpoints
add the server's word: every so often the server signs a hash chained
through every message so far, with the time by its own clock. Afterwards,
nobody can change, drop or reorder a message without breaking every later
checkpoint. Nor can a session be passed off as having taken hours when the
server had it all at once.

A history is evidence, not proof. Someone can retype generated text by
hand, so it raises the cost of passing such text off as written, without
ruling it out.

```js
import {
  generateCheckpointKeys,
  HistoryChain,
  MessageEncoder,
  verifyHistory,
} from "@b9g/revise/format.js";

// On the server: chain each message as the history keeps it.
const keys = await generateCheckpointKeys();
const chain = new HistoryChain(documentId);
const encoder = new MessageEncoder();
file.write(encoder.encodeHeader());
chain.add(message);
file.write(encoder.encode(message));
const checkpoint = await chain.checkpoint(Date.now(), keys);
file.write(encoder.encodeCheckpoint(checkpoint));

// Anyone with the history: check every checkpoint against it.
const {messages, checkpoints, covered} = await verifyHistory(bytes);
```

Start the document empty and make any initial text its first edit, as the
example server does, so that the history has all of the text: a checkpoint
says nothing about a `value` the copies started from.

- `HistoryChain` — `add(messages)` appends to the history;
  `checkpoint(time, keys)` signs it as it stands, never with an earlier time
  than the last; `new HistoryChain(id,
  checkpoint)` carries on from the last one, without the messages before it; `verify(checkpoint)`
  throws unless a checkpoint is signed and matches the history so far.
- `verifyHistory(bytes)` — Reads a stored history and checks each
  checkpoint in it. It returns the messages, the checkpoints, how many
  messages they cover, and a chain to carry on from. Which keys to trust is
  up to you: each checkpoint carries the key that signed it.
- `verifySignature(checkpoint)` checks a signature alone.

Signatures are ECDSA on P-256 with SHA-256, which every WebCrypto supports.
[docs/format.md](docs/format.md) gives the exact bytes.

