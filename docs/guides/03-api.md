---
title: API Reference
description: API reference for Revise.js
---

`@b9g/revise` has four modules:

| Module | Contents |
|--------|----------|
| `@b9g/revise/contentarea.js` | [`ContentAreaElement`](#contentareaelement) |
| `@b9g/revise/edit.js` | [`Edit`](#edit) |
| `@b9g/revise/state.js` | [`EditableState`](#editablestate), with [collaboration](#collaboration), and [`Keyer`](#keyer) |
| `@b9g/revise/format.js` | The [binary format](#binary-format) and [signed histories](#signed-histories) |

## ContentAreaElement

A custom element (`<content-area>`) with an API modeled after [`HTMLTextAreaElement`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLTextAreaElement). Wraps a `contenteditable` element and translates DOM mutations into `Edit` objects.

```js
import {ContentAreaElement} from "@b9g/revise/contentarea.js";

customElements.define("content-area", ContentAreaElement);
```

### Properties

| Property | Type | Description |
|----------|------|-------------|
| `value` | `string` | The text content of the element |
| `selectionStart` | `number` | The start index of the selection |
| `selectionEnd` | `number` | The end index of the selection |
| `selectionDirection` | `SelectionDirection` | `"forward"`, `"backward"` or `"none"` |
| `composing` | `boolean` | Read-only. Whether the user is composing text with an input method editor (IME). Changing the DOM or the selection meanwhile cuts the composition short |

### Methods

- **`getSelectionRange(): SelectionRange`** — Returns `{start, end, direction}` for the current selection.

- **`setSelectionRange(start, end, direction?): void`** — Sets the selection within the content area.

- **`indexAt(node, offset): number`** — Converts a DOM position (node + offset) to a text index.

- **`nodeOffsetAt(index): [Node | null, number]`** — Converts a text index to a DOM position.

- **`source(name): boolean`** — Tags the next DOM mutation cycle so `contentchange` events include a `source` property. Call this before making DOM changes from your rendering code so you can distinguish render-triggered changes from user edits. Returns `true` if the content actually changed.

### Events

**`contentchange`** — Dispatched when the content changes. The event's `detail` contains:

```ts
{
  edit: Edit;                      // The edit describing the change
  source: string | symbol | null;  // The source tag, or null for user edits
  mutations: MutationRecord[];     // The DOM mutations it came from
}
```

Text composed with an IME arrives as one event, once the composition is finished.

Call `event.preventDefault()` to revert the DOM mutation. This lets you apply the edit to your own state and re-render instead of letting the browser's mutation stand.

## Edit

A compact, composable data structure for representing changes to strings.

```js
import {Edit} from "@b9g/revise/edit.js";
```

### Instance Methods

- **`apply(text): string`** — Apply the edit to a string, returning the new string.

- **`invert(): Edit`** — Return the inverse edit. Applying the inverse undoes the original edit.

- **`compose(that): Edit`** — Compose two sequential edits into one. If edit A transforms text from state 1 to state 2, and edit B transforms from state 2 to state 3, then `A.compose(B)` transforms directly from state 1 to state 3.

- **`transform(that): [Edit, Edit]`** — Transform two edits made to the same text so that each can be applied after the other. For `[a2, b2] = a.transform(b)`, applying `a` then `b2` gives the same text as `b` then `a2`. When both insert at the same position, the insertion from `this` goes first. Text inserted inside a range which the other edit deletes is kept. This is enough for two parties; for more, use `EditableState`.

- **`normalize(): Edit`** — Normalize the edit by removing no-op operations.

- **`operations(): Array<Operation>`** — Get the list of retain, insert, and delete operations.

- **`hasChangesBetween(start, end): boolean`** — Check whether the edit modifies text in the given range.

### Properties

| Property | Type | Description |
|----------|------|-------------|
| `parts` | `Array<string \| number>` | The edit as plain data, safe to send as JSON. `new Edit(parts)` makes an edit from it |
| `inserted` | `string` | All of the text it inserts |
| `deleted` | `string` | All of the text it deletes |

### Static Methods

- **`Edit.diff(text1, text2, hint?): Edit`** — Compute an edit that transforms `text1` into `text2`. It is the smallest edit by lines and then by words, so text which stayed the same between two changes is left alone, along with any carets in it and who wrote it.

  Give a `hint` for one change in one place, such as typing or pasting: the smaller of where the selection started before and after it. The edit then replaces a single range, even if some of the new text is the same as the old, and the hint settles which of several equal characters was typed. `<content-area>` does this for you.

- **`Edit.builder(value?): EditBuilder`** — Create a builder for constructing edits operation-by-operation.

### EditBuilder

Fluent builder for constructing edits:

```js
const edit = Edit.builder("Hello World")
  .retain(5)
  .delete(6)
  .insert(" Revise")
  .build();

edit.apply("Hello World"); // "Hello Revise"
```

- **`insert(value): EditBuilder`**
- **`retain(length): EditBuilder`**
- **`delete(length): EditBuilder`**
- **`concat(edit): EditBuilder`**
- **`build(): Edit`**

## EditableState

A framework-agnostic state coordinator that ties together value, keyer, history, and selection.

```js
import {EditableState} from "@b9g/revise/state.js";

const state = new EditableState({value: "initial text"});
```

### Options

All are optional. Those for working with other copies are under [Collaboration](#collaboration).

| Option | Type | Description |
|--------|------|-------------|
| `value` | `string` | The text to start with |
| `undoLimit` | `number` | The most steps of undo to keep. All of them, unless given. Change it later as `history.limit` |
| `saved` | `SavedState` | What `save()` returned, to resume from it |

### Properties

| Property | Type | Description |
|----------|------|-------------|
| `value` | `string` | The current text |
| `keyer` | `Keyer` | The keyer for stable line keys |
| `selection` | `SelectionRange \| undefined` | The selection, from the last edit or `select()` |
| `source` | `string \| null` | The source of the last change: the one given to `applyEdit()`, `"remote"` for an edit from another copy, or `"reset"` |
| `history` | `EditHistory` | Which edits undo and redo take back. The state drives it, so you rarely need it |

### Methods

- **`applyEdit(edit, options?): void`** — Apply an edit, updating value, keyer, history, and selection. Options can be a source string or `{source?, history?, join?}`. With `history: false`, undo does not take the edit back. With `join: true`, undo takes it back along with the last step, even after a checkpoint or someone else's edit.

- **`setValue(newValue, options?): void`** — Set a new value. The edit is `Edit.diff()` of the current value and the new one, without a hint, so what stayed the same is left alone.

- **`undo(): Edit | null`** — Undo the last edit group. Returns the change it made, or `null` if there was nothing to undo.

- **`redo(): Edit | null`** — Redo the last undone edit group, likewise.

- **`undoStep: string | undefined`**, **`redoStep: string | undefined`** — Names for the steps which undo and redo would come to first. A name stays the same as its step is joined, undone, redone and saved, so you can keep things of your own by it. Right after `undo()`, `redoStep` is the step which was undone. Right after `redo()`, `undoStep` is the one redone.

- **`canUndo(): boolean`**

- **`canRedo(): boolean`**

- **`checkpoint(): void`** — Break the current edit group. Consecutive simple edits, such as typing, are one group until then. Call this when the cursor moves without editing.

- **`select(selection): void`** — Record where the selection is, so that other people's edits move it from there. `Editable` does this for you.

- **`save(): SavedState`** — The document with its undo history, as plain data which is safe to store as JSON. Resume it with `new EditableState({saved})`, and undo carries on where it was. Only one copy may resume a save. To start another copy, use `snapshot()`.

- **`reset(value?): void`** — Start over as a new document, with an empty history.

### Upgrading from 0.1

- `undo()` and `redo()` return an `Edit` or `null`, where they returned a boolean. Code which only tests whether they did anything still works.
- `@b9g/revise/history.js` and `@b9g/revise/keyer.js` are gone. Import `Keyer` from `@b9g/revise/state.js`. Undo is part of `EditableState`.

## Keyer

Assigns stable integer keys to text positions and keeps them in sync as edits are applied. An `EditableState` has one. Make your own only if you hold the text some other way.

```js
import {Keyer} from "@b9g/revise/state.js";
```

- **`keyAt(index): number`** — Get or create a stable key for the character at a given index. The key moves with that character, as long as `transform()` is called after each edit.

- **`transform(edit): void`** — Update all key positions after an edit. `EditableState` calls this for you.

## Collaboration

Every `EditableState` is a copy of its document which can be kept in sync with other copies by exchanging messages. Each local edit makes one small message, which you send to the others however you like: through a server, which holds a copy like any other, or directly between peers.

```js
const state = new EditableState({
  value: "hello",
  id: "alice",
  send: (message) => socket.send(JSON.stringify(message)),
});

socket.onmessage = (event) => {
  // Re-render if it changed the text
  if (state.receive(JSON.parse(event.data))) render();
};
```

Messages may arrive in any order, and more than once. Copies which have received the same messages hold the same text. When people type at the same place before seeing each other's text, what each one typed stays together. Undo takes back only this copy's own edits, wherever that text is now.

[`examples/server`](https://github.com/bikeshaving/revise/tree/main/examples/server) is a complete server and client, which keeps documents in SQLite.

### Options

| Option | Type | Description |
|--------|------|-------------|
| `id` | `string` | A name for this copy which no other copy of the document uses, ideally handed out by a server. Generated unless given |
| `send` | `(message) => void` | Called with the message for each local edit |
| `share` | `(presence) => void` | Called when this copy's selection moves |
| `author` | `string` | Who is editing, stamped on each message and presence |
| `now` | `() => number` | A clock, such as `Date.now`, which stamps each message with its `time`. Keystroke timing says a good deal about who is typing, so it is off unless given |
| `snapshot` | `StateSnapshot` | Another copy's `snapshot()`, to join its document instead of starting from `value` |

Copies which start from a `value` must all start from the same one.

### Edits

- **`receive(message): Edit | null`** — Apply an edit from another copy. Returns the change it made to this one, or `null` if it made none. The selection stays with the text around it. Throws a [`TrimmedError`](#trimming) if the message needs edits which this copy has discarded, and another error for a message no copy could have made, which it drops. A message can let in others which were waiting for it. If one of those can't go in, the rest still do before it throws.

- **`pause(): void`** and **`resume(): Edit | null`** — Hold the edits received in between, so that the text stays as it is. Pause while `area.composing` is true. `Editable` does this for you. If any of them can't go in, `resume()` takes the rest and then throws.

- **`version: StateVersion`** — Which edits this copy has, as the highest clock from each copy, such as `{alice: 12, bob: 9}`. After a disconnection, compare versions to find what the other side missed.

- **`reset(value)`** starts a new document, so every copy must reset to the same value, and messages from before must not reach a copy which has reset. Where documents have ids, give the new one its own.

A `StateMessage` is plain data: `{id, parents, edit}`, or `{id, parents, revert}` for an undo or redo. It may also have `time`, `author` and `source`.

### Carets

Copies can show where each other's carets and selections are. These are sent beside the edits, and are not part of the document.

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
  render(); // draw state.peers over the text
};
```

- **`peers: Peer[]`** — The other copies which show a selection, as `{id, author?, selection}`. Each selection is in this copy's text, and moves with it. Typing moves its author's caret without a presence, so `share` is not called for each keystroke.

- **`receivePresence(presence): boolean`** — Take a presence from another copy. Returns whether `peers` changed.

- **`presence(id?): StatePresence | undefined`** — The presence of this copy, or of another by its id, to send to a copy which has just connected.

- **`select(undefined)`** shows the others no selection.

- **`removePeer(id): StatePresence | undefined`** — Stop showing a copy which has disconnected. Returns the presence which says so, for whoever noticed to send to the others, or undefined if it showed none. It shows again if it comes back, and its edits are still expected. If it has left for good, call `forget(id)` as well.

### Joining

**`since(version): StateMessage[]`** is the edits which a copy with that `version` lacks. Send them to one which has been away:

```ts
for (const message of alice.since(bob.version)) {
  bob.receive(message);
}
```

It throws a `TrimmedError` if this copy has trimmed any of them. The other copy then has to start again from a snapshot which still has them.

Do not combine a copy's own edits with `compose()` while messages arrive: an edit made after someone else's is an edit of a document which the one before never saw. Compose the edits which `receive()` returns along with your own, in the order they were applied.

**`snapshot(): StateSnapshot`** is the document as plain data, from which a new copy starts:

```js
const carol = new EditableState({id: "carol", snapshot: alice.snapshot()});
```

**Sharing a document which is already open** needs nothing from the state but callbacks which look up the connection each time:

```ts
let room: Room | undefined;
const state = new EditableState({
  value,
  send: (message) => room?.send(message),
  share: (presence) => room?.share(presence),
});
```

Give those when you make the state, and set `room` whenever sharing starts. The first thing to send is a `snapshot()` for a new copy, or `since(version)` for one which was here before, then `presence()`, if there is one. Set `room` in the same turn, so that no edit falls between. The undo history carries on through all of it.

### Reviewing history

**`review(): Review`** replays the history, to show what the document was and what has changed since, by whom. It is as of when you call it, and `receive()` keeps it up to date. It takes a few hundred bytes for each edit, so let go of it when done.

- **`read(version): string`** — The text as of a version.

- **`compare(from?, to?, options?): ReviewSpan[]`** — The text of two versions as one, in runs. From the start of the history to now, if not given. Each run has:
  - `text`
  - `start` — Where it starts in the text of the runs put together, leaving out any which are gone.
  - `change` — `"insert"` if only the later version has it, `"delete"` if only the earlier one does, or null if both do.
  - `id` — The edit which typed it, or null if the document began with it. The second part of an id is the copy which made the edit.
  - `by` — The edits which made the change.

  With `{gone: true}`, there are also runs with a `change` of `"gone"`: text typed after the earlier version and taken out before the later one. If someone types "cat" and then replaces it with "dog", rejecting only the second edit brings "cat" back. To reject both as one change, revert the edits of the gone run too.

- **`messages: StateMessage[]`** — Every edit, in order. For a timeline, add them to a version one at a time.

- **`version: StateVersion`** — The latest version it has.

- **`receive(message)`** — Takes in an edit made since, for a page which stays up to date without replaying the history each time. Give it each message the state sends or receives, in any order. To catch up all at once, give it each of `state.since(review.version)`.

**`revert(ids): Edit | null`** takes back the given edits, whoever made them, and leaves every other in place. It is a new edit, so the history keeps both, and `undo()` takes it back. An edit is taken back whole, everywhere it changed the text.

```js
const lastSeen = state.version;
// ... later
const spans = state.review().compare(lastSeen);

// Who wrote what is there now
const authors = spans
  .filter((span) => span.change !== "delete")
  .map((span) => [span.text, span.id && span.id[1]]);

// Reject the first change
const change = spans.find((span) => span.change);
if (change) state.revert(change.by);
```

Typing makes a run for each keystroke, so group them as suits your page: by author, by place, or by time. Lines are often added at the end of another line, so an insertion can begin with a line break: to take someone to a change, skip any line breaks it starts with.

A state does not keep the time or author of each message, but `send` gets every edit, undo and redo made here, whether or not there is anyone to send it to. Note the time of each there, and of others' where you call `receive()`:

```js
const times = new Map();
const state = new EditableState({
  now: Date.now,
  send: (message) => times.set(message.id.join(), message.time),
});
// ... later
const madeAt = change.by.map((id) => times.get(id.join()));
```

To show what changed since a file was last saved, keep `state.version` each time you write it, and give that to `compare()`.

To review a stored history which goes back further than the state does, make a state from it:

```js
const past = new EditableState({
  snapshot: {base, trimmed: {}, heads: [], messages},
});
const review = past.review();
```

Here `base` is the text the document began with. Send reverts from the live state, not from this one. Both `read()` and `compare()` throw a `TrimmedError` for a version from before what was trimmed, and so does `revert()` for an edit which was trimmed. A copy which has trimmed an edit that another reverts has to start again from a snapshot, so trim less if people can reject old changes.

### Trimming

A state keeps a log of edits, so that it can place edits which arrive late and undo old ones. The start of the log can go once every other copy has it and nobody's undo can reach it.

- **`trim(versions?, reaches?): number`** — Discard what can go, and return how many edits that was. `versions` maps each other copy's id to a `version` it reported, and `reaches` lists the `reach` each reported with it. If a copy reported no reach, use the first edit received from it since, as its undo may reach that. Every other copy must be accounted for, by a version or by an edit received from it, or nothing is discarded. That includes the copies in the `version` of a snapshot this one started from, so `forget()` those which have left.

- **`reach: EditId | undefined`** — The oldest edit which this copy's undo or redo can still take back. Without an `undoLimit`, that keeps most of the log.

- **`forget(id): void`** — Stop waiting for a copy which has left for good. If it comes back, it should start again from a snapshot.

- **`trimmed: StateVersion`** and **`size: number`** — Which edits have been discarded, and how many are left in the log.

- **`TrimmedError`** — Thrown by `receive()` for an edit made before some of what was trimmed, such as one made offline by someone who was forgotten too soon. The copy has to start again from a snapshot which has those edits, so something, such as your server, should keep every message.

## Binary format

A compact encoding for messages. Typing takes two or three bytes a keystroke, where JSON takes about seventy. [docs/format.md](https://github.com/bikeshaving/revise/blob/main/docs/format.md) specifies it.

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

Each message is encoded against the ones before it, so a stream must be read whole and in order. Use a new encoder and decoder for each connection, in each direction.

- **`encoder.encode(messages): Uint8Array`** — Takes a message or several, and returns the bytes which come next in the stream.

- **`decoder.decode(bytes): StateMessage[]`** — Takes the stream in pieces of any size, and returns the messages each piece completes. Throws a `FormatError` for bytes which are not a valid stream.

- **`encodeMessages(messages): Uint8Array`** and **`decodeMessages(bytes): StateMessage[]`** — A whole stream at once.

- **`encoder.encodeHeader(): Uint8Array`** — The bytes to start a file with, such as `essay.md.edits`, before any messages. They hold a signature which tells what the file is. Decoders read streams with or without it.

- **`encoder.encodePresence(presence)`** and **`new MessageDecoder({onPresence})`** — Presences, in the same stream.

- **`encoder.encodeCheckpoint(checkpoint)`** and **`new MessageDecoder({onCheckpoint})`** — Checkpoints, as below.

## Signed histories

The messages of a document, kept in order, are a record of how it was written, deleted text included. A server can sign checkpoints into it, each with the time. Nobody can then change, drop or reorder what came before a checkpoint without breaking it.

```js
import {
  generateCheckpointKeys,
  HistoryChain,
  MessageEncoder,
  verifyHistory,
} from "@b9g/revise/format.js";

// On the server, for each message as it is stored
const keys = await generateCheckpointKeys();
const chain = new HistoryChain(documentId);
const encoder = new MessageEncoder();
file.write(encoder.encodeHeader());
chain.add(message);
file.write(encoder.encode(message));

// Every so often
const checkpoint = await chain.checkpoint(Date.now(), keys);
file.write(encoder.encodeCheckpoint(checkpoint));

// Anyone with the stored bytes
const {messages, checkpoints, covered} = await verifyHistory(bytes);
```

- **`HistoryChain`** — `add(messages)` appends to the history, `checkpoint(time, keys)` signs it as it stands, never with an earlier time than the last, and `verify(checkpoint)` throws unless a checkpoint is signed and matches. `new HistoryChain(id, checkpoint)` carries on from an earlier checkpoint.

- **`verifyHistory(bytes)`** — Read a stored history and check every checkpoint in it. `covered` is how many of the messages they cover. Each checkpoint carries the key which signed it; which keys to trust is up to you.

- **`verifySignature(checkpoint)`** — Check one signature alone.

Start such a document empty, and make any initial text its first edit, because a checkpoint says nothing about a `value` the copies started from.

This is evidence, not proof. Times and sources come from the clients, and someone can retype generated text by hand.
