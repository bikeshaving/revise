# Revise.js

Revise is a JavaScript library for building rich-text editors on top of
[`contenteditable`](https://developer.mozilla.org/en-US/docs/Web/HTML/Global_attributes/contenteditable).
It provides low-level foundations — a custom element, an edit data structure,
a keyed reconciler, and a state coordinator — so that any framework can build
editing experiences without fighting the DOM.

```
npm install @b9g/revise
```

## Status

Early beta. The API is stabilizing but may still change. Recommended for
developers who aren’t afraid of stepping through DOM code in a debugger.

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
state.undo(); // returns true if there was something to undo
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
  and a server which orders every edit; for anything else, use `Replica`.
- `normalize(): Edit` — Normalize the edit (remove no-ops).
- `operations(): Array<Operation>` — Get the list of retain/insert/delete operations.
- `hasChangesBetween(start, end): boolean`
- `Edit.diff(text1, text2, hint?): Edit` — Compute an edit from two strings.
- `Edit.createBuilder(value): EditBuilder` — Create a builder for constructing edits operation-by-operation.

**`EditBuilder`** — Fluent builder for constructing edits:
`insert(value)`, `retain(length)`, `delete(length)`, `concat(edit)`, `build()`.

### `@b9g/revise/history.js`

**`EditHistory`** — Undo/redo stack that automatically composes consecutive
simple edits into groups.

- `append(edit): void` — Record an edit. Consecutive simple edits are composed; complex edits (multiple operations) trigger a checkpoint.
- `checkpoint(): void` — Break the current edit group.
- `undo(): Edit | undefined` — Pop the undo stack and return the inverted edit.
- `redo(): Edit | undefined` — Pop the redo stack and return the edit.
- `canUndo(): boolean`
- `canRedo(): boolean`

### `@b9g/revise/keyer.js`

**`Keyer`** — Assigns stable integer keys to text positions and keeps them in
sync as edits are applied. Use `keyAt(index)` to get a stable key for the
character at a given index, then call `transform(edit)` after each edit to
update all key positions.

- `keyAt(index): number` — Get or create a stable key for a text position.
- `transform(edit): void` — Update all key positions after an edit.

### `@b9g/revise/replica.js`

**`Replica`** — A copy of a document which can be edited independently and
kept in sync with other copies by exchanging messages. Each local edit
produces one small message, which is sent once. Messages may arrive in any
order and more than once, and replicas which have received the same messages
hold the same text. How messages travel is up to you: a server which relays
them is itself a replica, and so is each peer in a network without one.

```js
import {Edit} from "@b9g/revise/edit.js";
import {Replica} from "@b9g/revise/replica.js";

const alice = new Replica("alice", "hello");
const bob = new Replica("bob", "hello");

const fromAlice = alice.edit(new Edit([5, "", " world", 5]));
const fromBob = bob.edit(new Edit([0, "h", "H", 5]));

alice.receive(fromBob);
bob.receive(fromAlice);
alice.value; // "Hello world"
bob.value; // "Hello world"
```

- `new Replica(site, value?)` — `site` must be unique among the replicas of a
  document, and every replica must start from the same `value`.
- `value: string` — The current text.
- `edit(edit): ReplicaMessage` — Apply a local edit and return the message to
  send to other replicas.
- `receive(message): Edit | null` — Integrate a message. Returns the edit which
  takes the previous value to the new one, or `null` if the value did not
  change (a duplicate, or a message waiting for one it depends on).
- `revert(ids): Edit | null` — Selective undo. Computes the edit which takes
  back the edits with the given ids in the current value, and leaves every
  other edit in place: characters they inserted are deleted, and characters
  they deleted come back where they were, unless someone else deleted them
  too. It does not change the value; pass the result to `edit()` to apply and
  send it. Any replica can revert any edit it has, its own or another's.
  Returns `null` if there is nothing left to undo. To redo, revert the edit
  which did the undoing.
- `has(id): boolean`, `size: number`

```js
const message = alice.edit(new Edit([5, "", "!", 5])); // "hello!"
bob.receive(message);
bob.edit(new Edit([0, "h", "H", 6])); // "Hello!"
const undo = alice.revert([message.id]);
alice.edit(undo); // "hello", then "Hello" once Bob's edit arrives
```

A `ReplicaMessage` is `{id, parents, edit}`: the id of the edit, the ids of
the latest edits its author had seen, and the parts of a plain `Edit`. It is
safe to send as JSON.

**Trimming and joining.** A replica keeps a log of edits so that it can
place edits which arrive late, and revert old ones. Once no message still to
come can be concurrent with the start of the log, that part can go:

- `version: ReplicaVersion` — For each site, the highest clock of its edits
  which this replica has integrated, such as `{alice: 12, bob: 9}`. Safe to
  send as JSON.
- `trim(versions?): number` — Discards the start of the log which every
  other replica is known to have integrated, and returns how many edits it
  discarded. `versions` maps each other replica's site to a version it
  reported, which may be out of date. A replica which has sent this one an
  edit needs no report; the latest edit received from it says what it had
  seen. Every replica of the document must be accounted for one way or the
  other, or nothing is discarded. Discarded edits can no longer be reverted.
- `snapshot(): ReplicaSnapshot` — The replica's state, safe to send as JSON.
- `Replica.from(site, snapshot)` — Starts a new replica from a snapshot,
  without the edits before it. The others must account for it in `trim()`
  from then on.

```js
// Each replica shares its version now and then, for instance with messages.
alice.trim({bob: bobVersion});
// A new replica joins from anyone's snapshot.
const carol = Replica.from("carol", alice.snapshot());
```

- `forget(site)` — Stops waiting for a replica which has left for good, so
  that `trim()` can discard what it had not seen. That replica must send
  nothing more; if it comes back, it should start again from a snapshot.

A replica which leaves without being forgotten keeps the others from
trimming what it had not seen, so a long-lived document needs to agree on
who is still taking part, for instance with a server which forgets clients
that stay away too long.

**A server.** [`examples/server`](examples/server) is a WebSocket server for
one document, with a client page: new clients join from a snapshot, clients
which reconnect are sent what they missed and resend what they made
offline, and the server trims its log and forgets clients which stay away
too long. Run it with `npm run example:server` and open
http://localhost:3000 in several windows.

### `@b9g/revise/state.js`

**`EditableState`** — A framework-agnostic state coordinator that ties
together value, keyer, history, and selection.

- `value: string` — The current text.
- `keyer: Keyer` — The keyer for stable line keys.
- `history: EditHistory` — The undo/redo history.
- `selection: SelectionRange | undefined` — Selection computed from the last edit.
- `applyEdit(edit, options?): void` — Apply an edit, updating value/keyer/history/selection.
- `setValue(newValue, options?): void` — Set a new value by diffing against the current value.
- `undo(): boolean` — Undo the last edit group.
- `redo(): boolean` — Redo the last undone edit group.
- `canUndo(): boolean`
- `canRedo(): boolean`
- `checkpoint(): void` — Break the current edit group.
- `reset(value?): void` — Reset all state.

#### Collaboration

Give `EditableState` a `site` and a `send` callback to keep several copies of
a document in sync. Each copy uses a [`Replica`](#b9grevisereplicajs) inside.

```js
const state = new EditableState({
  value: "hello",
  site: "alice",
  send: (message) => socket.send(JSON.stringify(message)),
});

socket.onmessage = (event) => state.receive(JSON.parse(event.data));
```

- `receive(message): boolean` — Apply an edit from another copy. Returns
  whether the value changed. The selection moves with the text around it
  instead of jumping to the remote change.
- `select(selection)` — Record where the selection is, so that remote edits
  move it from there. `Editable` from `@b9g/crankeditable` does this for
  you; call it yourself if you render the document another way.
- `undo()` and `redo()` are selective: they take back this copy's own edits
  where that text is now, and leave everyone else's edits in place. A group
  with nothing left to undo, such as text someone else has since deleted, is
  skipped.
- `replica: Replica | undefined` — The replica, when a site was given.
- The `snapshot` option joins a document which is already being edited, from
  another copy's `replica.snapshot()`, instead of starting from `value`.
- `reset(value)` starts a new replica, so every copy must reset to the same
  value.
