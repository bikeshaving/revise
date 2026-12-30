---
title: Getting Started
description: Learn how to use Revise.js to build a rich text editor
---

This guide wires Revise up by hand, with no framework, to show how the pieces fit together. If you use [Crank](https://crank.js.org), the [`Editable` component](/guides/crank) does all of this for you.

## Installation

```bash
npm install @b9g/revise@next
```

These guides describe 0.2, which is in beta. Its API may change from one beta to the next, so depend on an exact version.

## Register the Custom Element

Revise provides a `ContentAreaElement` custom element that wraps `contenteditable` and translates DOM mutations into `Edit` objects.

```js
import {ContentAreaElement} from "@b9g/revise/contentarea.js";

customElements.define("content-area", ContentAreaElement);
```

Put an element with `contenteditable` inside it:

```html
<content-area>
  <div contenteditable="true"></div>
</content-area>
```

## Create State

`EditableState` ties together your document value, undo history, selection and keyer into a single object.

```js
import {EditableState} from "@b9g/revise/state.js";

const state = new EditableState({value: "Hello World!\n"});
```

## Render Keyed Lines

Render the value as one element per line. `state.keyer.keyAt(index)` gives each line a key which stays with it as the text around it changes. A framework can use the keys to keep each line's DOM nodes, so that the browser doesn't lose track of the cursor.

```js
const area = document.querySelector("content-area");

function escape(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

function render(selection) {
  const lines = state.value.split("\n");
  // Remove trailing empty string from final newline
  if (state.value.endsWith("\n")) lines.pop();

  let cursor = 0;
  const html = lines.map((line) => {
    const key = state.keyer.keyAt(cursor);
    cursor += line.length + 1;
    return `<div data-key="${key}">${escape(line) || "<br>"}</div>`;
  }).join("");

  area.querySelector("[contenteditable]").innerHTML = html;

  // Tag the DOM changes as ours, so they are not taken for the user's
  area.source("render");
  if (selection) {
    area.setSelectionRange(selection.start, selection.end, selection.direction);
  }
}

render();
```

Every render has to end with `area.source("render")`. Without it, the change you just made to the DOM is reported as if the user had typed it, and is applied to the state a second time.

## Listen for Changes

When the user types, the `<content-area>` element fires a `contentchange` event with an `Edit` describing the change. Call `preventDefault()` to revert the DOM, then apply the edit to your state and re-render.

```js
area.addEventListener("contentchange", (ev) => {
  const {edit, source} = ev.detail;

  // Ignore changes from our own re-renders
  if (source === "render") return;

  // Capture the cursor position before reverting the DOM
  const selection = area.getSelectionRange();

  // Revert the DOM mutation — we'll re-render from state
  ev.preventDefault();

  // Apply the edit
  state.applyEdit(edit);

  // Re-render from state.value, and restore the cursor
  render(selection);
});
```

### IME

An input method editor (IME) lets people compose text before it is final. Many languages are written with one, and most phone keyboards work as one for every language. During a composition, `area.composing` is true. Changing the DOM or the selection then would cut the composition short, so if anything other than `contentchange` makes you render, such as a timer or someone else's edit, wait until `area.composing` is false. The composed text arrives as one `contentchange` when it is finished.

## Undo/Redo

Undo and redo are built into `EditableState`. The history automatically groups consecutive simple edits together, and starts a new group at a complex edit, such as replacing a selection, or when you call `checkpoint()`, which you should do when the cursor moves.

```js
state.undo();       // returns the Edit it made, or null if there was nothing to undo
state.redo();       // likewise
state.checkpoint(); // explicitly break the current edit group
```

To integrate with the browser's native undo/redo, intercept `beforeinput` events:

```js
area.addEventListener("beforeinput", (ev) => {
  if (ev.inputType === "historyUndo") {
    ev.preventDefault();
    if (state.undo()) render(state.selection);
  } else if (ev.inputType === "historyRedo") {
    ev.preventDefault();
    if (state.redo()) render(state.selection);
  }
});
```

## Next Steps

- Let several people edit at once: every `EditableState` can be kept in sync with others, as [Collaboration](/guides/api#collaboration) describes
- See the [live demos](/) for complete examples with syntax highlighting and social highlighting
- Read the [API reference](/guides/api) for the full EditableState, Edit, and ContentAreaElement APIs
- Read [Using Revise with Crank](/guides/crank) for the ready-made Crank.js integration, [`@b9g/crankeditable`](https://github.com/bikeshaving/revise/tree/main/packages/crankeditable)
