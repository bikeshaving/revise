import {createElement} from "@b9g/crank/crank.js";
import type {Context} from "@b9g/crank/crank.js";
import {renderer} from "@b9g/crank/dom.js";

import {
	Editable,
	EditableState,
} from "../../packages/crankeditable/src/crank-editable.ts";

const COMPLETION = "Ada Lovelace <ada@example.com>, ";
const state = new EditableState({value: "Ad\n"});
(window as any).state = state;

function *App(this: Context) {
	// Not `refresh`: the bundle is a script, so that would replace the library's
	// own function of that name.
	(window as any).rerender = () => this.refresh();
	for ({} of this) {
		yield (
			<Editable state={state} onstatechange={() => this.refresh()}>
				<div
					contenteditable="true"
					spellcheck={false}
					onkeydown={(ev: KeyboardEvent) => {
						if (ev.key !== "Tab") return;
						ev.preventDefault();
						const line = state.value.split("\n")[0];
						if (COMPLETION.startsWith(line.trim())) {
							this.refresh(() => {
								state.setValue(COMPLETION + "\n");
							});
						}
					}}
				>
					<div>{state.value.split("\n")[0] || <br />}</div>
				</div>
			</Editable>
		);
	}
}

renderer.render(<App />, document.body);
