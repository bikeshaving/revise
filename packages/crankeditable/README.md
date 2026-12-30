# @b9g/crankeditable

A [Crank.js](https://crank.js.org) component that bridges
[`@b9g/revise`](https://github.com/bikeshaving/revise) to the DOM. It handles
contenteditable event wiring, undo/redo, selection preservation, and cursor
scrolling so your component only needs to render lines from state.

```
npm install @b9g/crankeditable@next @b9g/crank @b9g/revise@next
```

## Usage

```jsx
import {renderer} from "@b9g/crank/dom";
import {EditableState} from "@b9g/revise/state.js";
import {Editable} from "@b9g/crankeditable";

function* MyEditor() {
  const state = new EditableState({value: "Hello World!\n"});

  for ({} of this) {
    const lines = state.value.split("\n");
    if (state.value.endsWith("\n")) lines.pop();

    let cursor = 0;
    yield (
      <Editable state={state} onstatechange={() => this.refresh()}>
        <div contenteditable="true">
          {lines.map((line) => {
            const key = state.keyer.keyAt(cursor);
            cursor += line.length + 1;
            return <div key={key}>{line || <br />}</div>;
          })}
        </div>
      </Editable>
    );
  }
}

renderer.render(<MyEditor />, document.getElementById("app"));
```

## How it works

`Editable` renders a `<content-area>` element (from `@b9g/revise`)
wrapping your children. It listens for:

- **`contentchange`** — Captures the browser selection, calls
  `preventDefault()` to revert the DOM mutation, applies the edit to
  `EditableState`, and dispatches a `statechange` event so the parent can
  re-render.

- **`beforeinput`** (`historyUndo`/`historyRedo`) and **`keydown`**
  (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Ctrl+Y) — Intercepts undo/redo and
  delegates to `state.undo()`/`state.redo()`.

- **`selectionchange`** — Calls `state.checkpoint()` when the cursor moves
  without editing, so undo groups break at natural boundaries.

While the user composes text with an input method editor (IME), `Editable`
leaves the page as it is, even if you refresh, and the state holds edits from
other people. Both catch up when the composition is over.

After each render it calls `contentArea.source("render")` to tag the DOM
update and restores the selection. After the user's own edits it scrolls the
cursor into view; other people's edits leave the page where it is.

## Props

| Prop | Type | Description |
|------|------|-------------|
| `state` | `EditableState` | The state object to read/write. Caller-owned. |
| `children` | `Children` | The rendered content (keyed lines, syntax-highlighted tokens, etc.) |

## Events

| Event | Bubbles | Description |
|-------|---------|-------------|
| `statechange` | Yes | Dispatched after every edit, undo, or redo. Listen with `onstatechange` on the component element to trigger a parent re-render. |
| `stateerror` | Yes | Dispatched with `event.detail.error` when the state throws while handling input: from your own `send`, or a `TrimmedError` for an edit which came during a composition. The editor is up to date by then and keeps working. Call `preventDefault()` once you have dealt with it, or it is reported as an uncaught error. |
