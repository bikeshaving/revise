import {expect, test} from "@playwright/test";
import type {Browser, CDPSession, Page} from "@playwright/test";

const port = (Number(process.env.PORT) || 3456) + 1;

async function open(browser: Browser, name: string): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	await page.goto(`http://localhost:${port}/d/${name}/`);
	await expect(page.locator("main")).toHaveAttribute("data-connected", "true");
	await page.locator("[contenteditable]").focus();
	return page;
}

const value = (page: Page): Promise<string> =>
	page.locator("content-area").evaluate((el: any) => el.value);

const select = (page: Page, start: number, end = start): Promise<void> =>
	page
		.locator("content-area")
		.evaluate(
			(el: any, [start, end]) => el.setSelectionRange(start, end),
			[start, end],
		);

/** What the page shows, which is ahead of the document during a composition. */
const shown = (page: Page): Promise<string> =>
	page.locator("[contenteditable]").innerText();

/** Composes as an input method does, a kana at a time, then converts. */
async function compose(
	page: Page,
	cdp: CDPSession,
	steps: string[],
	pause = 0,
): Promise<void> {
	for (const text of steps) {
		await cdp.send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});
		await page.waitForTimeout(pause);
	}
}

const NIHONGO = ["に", "にほ", "にほん", "にほんご", "日本語"];
const START =
	"Edit me in several windows.\nTake one offline, edit both, and bring it back.\n";

test.describe("An input method", () => {
	test("composes slowly, while the page refreshes", async ({browser}) => {
		const page = await open(browser, "ime-slow");
		const cdp = await page.context().newCDPSession(page);
		await select(page, 5);
		// Longer than the page goes between renders.
		await compose(page, cdp, NIHONGO, 700);
		expect(await shown(page)).toContain("Edit 日本語me");
		await cdp.send("Input.insertText", {text: "日本語"});
		await expect.poll(() => value(page)).toBe(START.replace("me", "日本語me"));
		await page.keyboard.type("!");
		await expect.poll(() => value(page)).toBe(START.replace("me", "日本語!me"));
	});

	test("is not disturbed by what someone else types", async ({browser}) => {
		const a = await open(browser, "ime-two");
		const b = await open(browser, "ime-two");
		const cdp = await a.context().newCDPSession(a);
		await select(a, 5);
		await compose(a, cdp, NIHONGO.slice(0, 3));
		// Before it, after it, and just where it is.
		await select(b, 0);
		await b.keyboard.type("Hi. ");
		await select(b, 9);
		await b.keyboard.type("[b]");
		await select(b, (await value(b)).length - 1);
		await b.keyboard.type(" End.");
		await a.waitForTimeout(700);
		expect(await shown(a)).toContain("Edit にほんme");
		await compose(a, cdp, NIHONGO.slice(3));
		expect(await shown(a)).toContain("Edit 日本語me");
		await cdp.send("Input.insertText", {text: "日本語"});
		await expect.poll(() => value(b)).toContain("日本語");
		await expect.poll(() => value(a)).toBe(await value(b));
		const text = await value(a);
		expect(text).toMatch(/^Hi\. Edit (日本語\[b\]|\[b\]日本語)me/);
		expect(text).toContain("back. End.\n");
		// The caret is still behind what was composed.
		await a.keyboard.type("!");
		await expect.poll(() => value(b)).toContain("日本語!");
	});

	test("replaces a selection, and undo takes it back whole", async ({
		browser,
	}) => {
		const page = await open(browser, "ime-replace");
		const cdp = await page.context().newCDPSession(page);
		await select(page, 0, 4);
		await compose(page, cdp, NIHONGO, 200);
		await cdp.send("Input.insertText", {text: "日本語"});
		await expect.poll(() => value(page)).toBe(START.replace("Edit", "日本語"));
		await page.getByRole("button", {name: "Undo"}).click();
		await expect.poll(() => value(page)).toBe(START);
	});

	test("can write nothing, and typing goes on", async ({browser}) => {
		const a = await open(browser, "ime-cancel");
		const b = await open(browser, "ime-cancel");
		const cdp = await a.context().newCDPSession(a);
		await select(a, 0);
		await compose(a, cdp, NIHONGO.slice(0, 2));
		await select(b, 0);
		await b.keyboard.type("b");
		await compose(a, cdp, [""]);
		await expect.poll(() => value(a)).toBe("b" + START);
		await select(a, 0);
		await a.keyboard.type("a");
		await expect.poll(() => value(b)).toBe("ab" + START);
	});

	test("works on an empty line, and one word after another", async ({
		browser,
	}) => {
		const page = await open(browser, "ime-empty");
		const cdp = await page.context().newCDPSession(page);
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.press("Backspace");
		await compose(page, cdp, NIHONGO, 200);
		await cdp.send("Input.insertText", {text: "日本語"});
		await compose(page, cdp, ["で", "です"], 200);
		await cdp.send("Input.insertText", {text: "です"});
		await expect.poll(async () => (await value(page)).trim()).toBe("日本語です");
		await page.keyboard.press("Enter");
		await compose(page, cdp, ["は", "はい"], 200);
		await cdp.send("Input.insertText", {text: "はい"});
		await expect.poll(async () => (await value(page)).trim()).toBe("日本語です\nはい");
	});
});
