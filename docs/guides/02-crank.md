---
title: Using Revise with Crank
description: Build contenteditable editors as ordinary Crank components with @b9g/crankeditable
---

Revise itself is framework-agnostic, and the [Getting Started](/guides/getting-started) guide wires up `<content-area>` and `EditableState` by hand. [`@b9g/crankeditable`](https://www.npmjs.com/package/@b9g/crankeditable) is a small [Crank](https://crank.js.org) component which does that wiring for you. It is currently the only ready-made integration, and it is how every demo on this site is built. If you use another framework, this guide still shows what an integration has to do.

## Installation

```bash
npm install @b9g/crankeditable@next @b9g/crank @b9g/revise@next
```

These guides describe 0.2, which is in beta. Its API may change from one beta to the next, so depend on an exact version.

`@b9g/crank` and `@b9g/revise` are peer dependencies. The package re-exports `EditableState` and `ContentAreaElement`, so one import is usually enough:

```js
import {Editable, EditableState} from "@b9g/crankeditable";
```

`Editable` registers the `<content-area>` custom element the first time it renders, so you do not have to call `customElements.define()` yourself.

## A minimal editor

An editor is a component which owns an `EditableState`, renders `state.value` inside a `contenteditable` element, and re-renders when the state changes.

```tsx live
import type {Context} from "@b9g/crank";
import {renderer} from "@b9g/crank/dom";
import {Editable, EditableState} from "@b9g/crankeditable";

function* PlainEditable(this: Context) {
  const state = new EditableState({
    value: `Hello World!
Edit me, then try undo and redo.
`,
  });
  for (const {} of this) {
    yield (
      <Editable state={state} onstatechange={() => this.refresh()}>
        <pre class="editable" contenteditable="true" spellcheck="false">
          {state.value}
        </pre>
      </Editable>
    );
  }
}

renderer.render(<PlainEditable />, document.body);
```

There are three parts:

1. **The state is yours.** Create the `EditableState` in your component and pass it as the `state` prop. `Editable` reads from it and writes to it, but never replaces it.
2. **The children are yours.** `Editable` renders a `<content-area>` around whatever you pass. One descendant should have `contenteditable="true"`.
3. **Re-rendering is yours.** When an edit, undo or redo changes the state, `Editable` dispatches a bubbling `statechange` event. Listen with `onstatechange` and call `this.refresh()`.

## What Editable does

Each time the user edits, `Editable`:

1. Reads the selection from the DOM, which reflects where the browser put the caret after the edit.
2. Calls `preventDefault()` on the `contentchange` event, which reverts the browser's DOM mutation.
3. Applies the edit to your `EditableState`, with a `source` which says how it came about: `type`, `paste`, `drop`, `cut`, `compose` or `replace`.
4. Dispatches `statechange`, so you re-render from `state.value`.
5. After the render, restores the selection and scrolls the caret into view. A render for someone else's edit does not scroll.

If the state throws along the way, such as from your own `send` function, `Editable` still finishes these steps, so the page and the state agree. Then it dispatches a `stateerror` event, with the error as `event.detail.error`. Call `preventDefault()` once you have dealt with it, or it is reported as an uncaught error.

The DOM is never the source of truth. The browser tells you what the user tried to do, and your component decides what the document looks like afterwards.

`Editable` also handles history. It intercepts the browser's native undo and redo (`historyUndo` and `historyRedo` input events, plus Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z and Ctrl+Y) and calls `state.undo()` and `state.redo()` instead. When the caret moves without an edit, it calls `state.checkpoint()`, so typing in two different places produces two separate undo steps.

While the user composes text with an input method editor (IME), `Editable` leaves the page as it is, even if you refresh, because any change would cut the composition short. The composed text arrives as one edit when it is finished, and your component renders again then.

## The rendering rule

The text which `<content-area>` reads from your rendered DOM must equal `state.value`. If you follow that rule, you can render the string however you like.

The plain example above satisfies it trivially, because the whole value is a single text node. Most editors render one block element per line instead. Each block contributes one newline, so split on `"\n"`, drop the empty string after the final newline, and render a `<br />` for empty lines so they keep their height:

```tsx live
import type {Context, Element} from "@b9g/crank";
import {renderer} from "@b9g/crank/dom";
import {Editable, EditableState} from "@b9g/crankeditable";

const KW = /\b(function|const|let|var|return|if|else|for|while|class|import|export|from|new|typeof)\b/g;

function highlight(line: string): (Element | string)[] {
  const result: (Element | string)[] = [];
  let lastIndex = 0;
  for (const match of line.matchAll(KW)) {
    const index = match.index!;
    if (index > lastIndex) result.push(line.slice(lastIndex, index));
    result.push(<span style="color: #c084fc">{match[0]}</span>);
    lastIndex = index + match[0].length;
  }
  if (lastIndex < line.length) result.push(line.slice(lastIndex));
  return result;
}

function* CodeEditable(this: Context) {
  const state = new EditableState({
    value: `function greet(name) {
  return 'Hello, ' + name;
}

const message = greet('World');
console.log(message);
`,
  });
  for (const {} of this) {
    const lines = state.value.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    let cursor = 0;
    yield (
      <Editable state={state} onstatechange={() => this.refresh()}>
        <pre class="editable" contenteditable="true" spellcheck="false">
          {lines.map((line) => {
            const key = state.keyer.keyAt(cursor);
            cursor += line.length + 1;
            return (
              <div key={key}>
                <code>{line ? highlight(line) : null}</code>
                <br />
              </div>
            );
          })}
        </pre>
      </Editable>
    );
  }
}

renderer.render(<CodeEditable />, document.body);
```

Highlighting is just a function from a line to JSX. Nothing about it is specific to editing.

### Keying lines

`state.keyer.keyAt(index)` returns a key for the character at `index`, and the keyer moves that key along with the character as edits are applied. Using the key of each line's first character as the Crank `key` means a line keeps its DOM node when lines are inserted or removed above it. This matters for more than performance: reusing the wrong nodes is how carets jump, IME compositions break and CSS transitions restart.

## Changing the document from code

You can edit the state directly at any time. Call `state.setValue()`, `state.applyEdit()`, `state.undo()` or `state.redo()`, then refresh. These edits go through the same history as typed ones, so they can be undone.

```tsx live
import type {Context} from "@b9g/crank";
import {renderer} from "@b9g/crank/dom";
import {Editable, EditableState} from "@b9g/crankeditable";

function* ToolbarEditable(this: Context) {
  const state = new EditableState({value: "Hello World!\n"});
  const update = (fn: () => unknown) => () => {
    fn();
    this.refresh();
  };

  for (const {} of this) {
    yield (
      <div>
        <p>
          <button onclick={update(() => state.setValue(state.value.toUpperCase()))}>
            Shout
          </button>
          {" "}
          <button onclick={update(() => state.setValue(state.value + "One more line.\n"))}>
            Add a line
          </button>
          {" "}
          <button disabled={!state.canUndo()} onclick={update(() => state.undo())}>
            Undo
          </button>
          {" "}
          <button disabled={!state.canRedo()} onclick={update(() => state.redo())}>
            Redo
          </button>
        </p>
        <Editable state={state} onstatechange={() => this.refresh()}>
          <pre class="editable" contenteditable="true" spellcheck="false">
            {state.value}
          </pre>
        </Editable>
      </div>
    );
  }
}

renderer.render(<ToolbarEditable />, document.body);
```

`statechange` only fires for changes which `Editable` made itself. When your own code changes the state, your own code calls `this.refresh()`.

## Custom key handling

To override what a key does, add an ordinary `onkeydown` handler to the `contenteditable` element, call `preventDefault()`, and edit the state yourself. The enclosing `<content-area>` gives you the selection as string indices, with the same API as a `<textarea>`.

```tsx
<Editable state={state} onstatechange={() => this.refresh()}>
  <pre
    class="editable"
    contenteditable="true"
    onkeydown={(ev: KeyboardEvent) => {
      if (ev.key !== "Tab" || ev.isComposing) return;
      ev.preventDefault();
      const area = (ev.currentTarget as HTMLElement).closest("content-area")!;
      const {selectionStart: start, selectionEnd: end} = area;
      const value = state.value;
      state.setValue(value.slice(0, start) + "  " + value.slice(end));
      this.refresh();
      area.setSelectionRange(start + 2, start + 2);
    }}
  >
    {state.value}
  </pre>
</Editable>
```

Check `ev.isComposing` before you handle a key. An IME uses keys such as Enter and Tab to choose what to write, and those are not meant for your editor.

When the edit came from the browser, `Editable` knows where the caret ended up. When the edit came from your code, it does not, so set the selection after refreshing, as the last line does. The todo list demo on the [home page](/) uses the same pattern to continue a list on Enter and to remove an empty item on Backspace.

## Editing together

Every `EditableState` is a copy of its document, and can be kept in sync with other copies. Give it a `send` function, which is called with a message for each local edit, and pass the messages of others to `receive()`. Here two editors in one page send each other theirs directly:

```tsx live
import type {Context} from "@b9g/crank";
import {renderer} from "@b9g/crank/dom";
import {Editable, EditableState} from "@b9g/crankeditable";

function* Together(this: Context) {
  const value = "Edit either one.\n";
  const alice: EditableState = new EditableState({
    id: "alice",
    value,
    send: (message) => bob.receive(message),
  });
  const bob: EditableState = new EditableState({
    id: "bob",
    value,
    send: (message) => alice.receive(message),
  });

  for (const {} of this) {
    yield (
      <div>
        {[alice, bob].map((state) => (
          <Editable
            key={state.id}
            state={state}
            onstatechange={() => this.refresh()}
          >
            <pre class="editable" contenteditable="true" spellcheck="false">
              {state.value}
            </pre>
          </Editable>
        ))}
      </div>
    );
  }
}

renderer.render(<Together />, document.body);
```

Undo in either one takes back only what was typed there. Between machines, send the messages over a connection, and refresh when one arrives:

```tsx
const state = new EditableState({
  id,
  snapshot,
  send: (message) => socket.send(JSON.stringify(message)),
});
socket.onmessage = (ev) => {
  if (state.receive(JSON.parse(ev.data))) {
    this.refresh();
  }
};
```

`Editable` takes care of the rest. It keeps the caret with the text around it as other people's edits arrive, tells the state where the selection is so that it can be shown to others, and holds other people's edits while the user is composing. `statechange` fires when it lets them in.

The [API reference](/guides/api#collaboration) covers carets, joining, saving and trimming, and [`examples/server`](https://github.com/bikeshaving/revise/tree/main/examples/server) is a complete server and client.

## Elements which stand in for text

Sometimes the rendered DOM should not literally contain the text it represents. Three attributes tell `<content-area>` what an element counts as:

| Attribute | Meaning |
|-----------|---------|
| `data-content="…"` | The element counts as this text. Its children are ignored. |
| `data-contentbefore="…"` | This text is counted before the element's children. |
| `data-contentafter="…"` | This text is counted after the element's children. |

An emoji drawn as an image uses `data-content`, so that the image is one emoji in the string:

```tsx
<img data-content="🔥" src={url} alt="🔥" draggable={false} />
```

A todo item uses `data-contentbefore` to hide its Markdown prefix behind a checkbox, and `data-content=""` to say that the checkbox itself is not text:

```tsx
<div key={key} data-contentbefore="- [x] ">
  <input type="checkbox" checked data-content="" contenteditable="false" />
  <span>{text}</span>
</div>
```

The string stays plain Markdown, and the rendering rule still holds.

## Reference

### Props

| Prop | Type | Description |
|------|------|-------------|
| `state` | `EditableState` | The state to read from and write to. Owned by the caller. |
| `children` | `Children` | The rendered content, including a `contenteditable` element. |

### Events

| Event | Bubbles | Description |
|-------|---------|-------------|
| `statechange` | Yes | Dispatched after `Editable` applies an edit, undo or redo to the state, or lets in edits held during a composition. |

### Exports

| Export | Description |
|--------|-------------|
| `Editable` | The component. |
| `EditableState` | Re-exported from `@b9g/revise/state.js`. |
| `ContentAreaElement` | Re-exported from `@b9g/revise/contentarea.js`. |
| `SelectionRange` | Type. `{start, end, direction}`. |
| `sourceOfInput` | Turns a `beforeinput` event's `inputType` into the `source` which `Editable` gives an edit. |
| `EditableProps` | Type. The props of `Editable`. |
| `CrankEditable`, `CrankEditableProps` | Deprecated aliases of `Editable` and `EditableProps`. |

See the [API reference](/guides/api) for `EditableState`, `Keyer` and `ContentAreaElement`.
