import {expect, test} from "@playwright/test";

test.describe("Editable with unrecorded mutations", () => {
	test.beforeEach(async ({page}) => {
		await page.goto("/pending.html");
		await page.locator("content-area").waitFor();
	});

	test("a keydown in the same task as typing sees the typed text first", async (
		{page},
	) => {
		const result = await page.evaluate(async () => {
			const area = document.querySelector("content-area") as any;
			const editable = area.querySelector("[contenteditable]") as HTMLElement;
			editable.focus();
			area.setSelectionRange(2, 2);
			const text = editable.querySelector("div")!.firstChild as Text;
			text.insertData(2, "a");
			editable.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Tab",
					bubbles: true,
					cancelable: true,
				}),
			);
			await new Promise((resolve) => setTimeout(resolve, 50));
			return {
				state: (window as any).state.value,
				area: area.value,
				dom: editable.textContent,
			};
		});
		expect(result.state).toBe("Ada Lovelace <ada@example.com>, \n");
		expect(result.area).toBe(result.state);
		expect(result.dom).toBe("Ada Lovelace <ada@example.com>, ");
	});

	// The browser says that the selection changed only after these are done.
	for (const [name, text, expected] of [
		["another person's edit", ">> Ada\n", {start: 4, end: 6}],
		["a render after one", "Ada\n", {start: 1, end: 3}],
		["two edits", "> > Ada\n", {start: 5, end: 7}],
	] as const) {
		test(`a selection made just before ${name} is kept`, async ({page}) => {
			const result = await page.evaluate(async (text) => {
				const {state, rerender} = window as any;
				const area = document.querySelector("content-area") as any;
				const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
				const other = new state.constructor({
					id: "other",
					snapshot: state.snapshot(),
					send: (message: unknown) => state.receive(message),
				});
				area.querySelector("[contenteditable]").focus();
				area.setSelectionRange(0, 0);
				await wait();
				other.setValue("Ada\n");
				rerender();
				await wait();

				area.setSelectionRange(1, 3);
				if (text.startsWith("> > ")) {
					other.setValue(text.slice(2));
					rerender();
				}

				other.setValue(text);
				rerender();
				await wait();
				const {start, end} = area.getSelectionRange();
				return {
					value: area.value,
					page: {start, end},
					state: {start: state.selection.start, end: state.selection.end},
				};
			}, text);
			expect(result).toEqual({value: text, page: expected, state: expected});
		});
	}
});
