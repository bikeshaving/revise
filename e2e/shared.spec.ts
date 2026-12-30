import {expect, test} from "@playwright/test";
import type {Page} from "@playwright/test";

const select = (page: Page, index: number): Promise<void> =>
	page.evaluate((index) => {
		const area = document.querySelector("content-area") as any;
		area.querySelector("[contenteditable]").focus();
		area.setSelectionRange(index, index);
	}, index);

/** The start of the text in the state, and on the page. */
const starts = (page: Page): Promise<string[]> => page.evaluate(() =>
	[
		(window as any).fixture.state.value,
		(document.querySelector("content-area") as any).value,
	].map((value: string) => value.split("\n")[0]));

test.describe("Editable with other people", () => {
	let uncaught: string[];
	test.beforeEach(async ({page}) => {
		uncaught = [];
		page.on("pageerror", (err) => uncaught.push(err.message));
		await page.goto("/shared.html");
		await page.locator("content-area").waitFor();
		await select(page, 0);
	});

	test("their edits leave someone who has scrolled where they are", async ({
		page,
	}) => {
		const scroll = () => page.evaluate(() => Math.round(window.scrollY));
		await page.evaluate(() => window.scrollTo(0, 2000));
		await expect.poll(scroll).toBe(2000);
		await page.evaluate(() => {
			const {other, refresh} = (window as any).fixture;
			other.setValue(other.value + "theirs\n");
			refresh();
		});
		await expect(page.getByText("theirs")).toBeAttached();
		await page.waitForTimeout(100);
		expect(await scroll()).toBe(2000);

		// Their own typing brings them back to it.
		await page.keyboard.type("x");
		await expect.poll(scroll).toBeLessThan(100);
		expect(await starts(page)).toEqual(["xline 0", "xline 0"]);
	});

	test("typing carries on after sending an edit fails", async ({page}) => {
		await page.evaluate(() => ((window as any).fixture.failing = true));
		await page.keyboard.type("abc", {delay: 20});
		await expect.poll(() => starts(page)).toEqual(["abcline 0", "abcline 0"]);
		// The app was told, and as it did nothing, so was the page.
		expect(
			await page.evaluate(() => (window as any).fixture.stateErrors),
		).toEqual(
			["Not connected"],
		);
		expect(uncaught).toEqual(["Not connected"]);

		// What was not sent can be sent later.
		expect(
			await page.evaluate(() => {
				const {state, other} = (window as any).fixture;
				for (const message of state.since(other.version)) {
					other.receive(message);
				}

				return other.value === state.value;
			}),
		).toBe(true);
	});

	test("undo shows on the page even if sending it fails", async ({page}) => {
		await page.keyboard.type("abc", {delay: 20});
		await expect.poll(() => starts(page)).toEqual(["abcline 0", "abcline 0"]);
		await page.evaluate(() =>
			Object.assign((window as any).fixture, {failing: true, handling: true}));
		await page.keyboard.press("Control+z");
		await expect.poll(() => starts(page)).toEqual(["line 0", "line 0"]);
		expect(
			await page.evaluate(() => (window as any).fixture.stateErrors),
		).toEqual(
			["Not connected"],
		);
		// The app has handled it.
		expect(uncaught).toEqual([]);
	});

	test("one bad edit during a composition loses none of the others", async ({
		page,
	}) => {
		await page.evaluate(() => ((window as any).fixture.handling = true));
		const cdp = await page.context().newCDPSession(page);
		for (const text of ["に", "にほ", "にほん"]) {
			await cdp.send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
		}

		await page.evaluate(() => {
			const {state, other, refresh} = (window as any).fixture;
			state.receive({id: [1, "bad"], parents: [], edit: [9, "", "x", 9]});
			other.setValue("theirs " + other.value);
			refresh();
		});
		await cdp.send("Input.insertText", {text: "日本"});
		await expect.poll(async () => {
			const [state, area] = await starts(page);
			return state === area && state.includes("theirs") && state.includes("日本");
		}).toBe(true);
		const errors =
			await page.evaluate(() => (window as any).fixture.stateErrors);
		expect(errors.length).toBe(1);
		expect(errors[0]).toContain("does not fit");
		expect(uncaught).toEqual([]);

		await page.keyboard.type("!");
		await expect.poll(async () => {
			const [state, area] = await starts(page);
			return state === area && state.includes("日本!");
		}).toBe(true);
	});
});
