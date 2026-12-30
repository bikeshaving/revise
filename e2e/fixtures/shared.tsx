import {createElement} from "@b9g/crank/crank.js";
import type {Context} from "@b9g/crank/crank.js";
import {renderer} from "@b9g/crank/dom.js";
import type {StateMessage} from "@b9g/revise/state.js";

import {
	Editable,
	EditableState,
} from "../../packages/crankeditable/src/crank-editable.ts";

const value = Array.from({length: 200}, (_, i) => `line ${i}\n`).join("");
// One name, because the names of a script's own functions are global as well,
// and `window.refresh` would replace one of the library's.
const w: any = ((window as any).fixture = {});

/** What the editor's own state sends, and whether the next one fails. */
w.sent = [] as StateMessage[];
w.failing = false;
w.state = new EditableState({
	id: "here",
	value,
	send(message) {
		if (w.failing) {
			w.failing = false;
			throw new Error("Not connected");
		}

		w.sent.push(message);
	},
});

/** Another person's copy, whose edits come here at once. */
w.other = new EditableState({
	id: "other",
	value,
	send: (message) => w.state.receive(message),
});
w.stateErrors = [] as string[];
w.handling = false;

function *App(this: Context) {
	w.refresh = () => this.refresh();
	for ({} of this) {
		yield (
			<Editable
				state={w.state}
				onstatechange={() => this.refresh()}
				onstateerror={(ev: CustomEvent) => {
					w.stateErrors.push(ev.detail.error.message);
					if (w.handling) {
						ev.preventDefault();
					}
				}}
			>
				<div contenteditable="true" spellcheck={false}>
					{(w.state.value as string).split("\n").slice(0, -1).map((line) => (
						<div style="height: 20px">{line || <br />}</div>
					))}
				</div>
			</Editable>
		);
	}
}

renderer.render(<App />, document.body);
