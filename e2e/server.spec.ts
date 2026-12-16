import {expect, test} from "@playwright/test";
import type {Browser, Page} from "@playwright/test";

const port = (Number(process.env.PORT) || 3456) + 1;
const url = `http://localhost:${port}/`;

/** A client in its own browser context, as a separate person would be. */
async function client(browser: Browser): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	await page.goto(url);
	await expect(page.locator("main")).toHaveAttribute("data-connected", "true");
	return page;
}

function value(page: Page): Promise<string> {
	return page.locator("content-area").evaluate((el: any) => el.value);
}

async function typeAt(page: Page, index: number, text: string) {
	await page.locator("[contenteditable]").focus();
	await page
		.locator("content-area")
		.evaluate((el: any, index: number) =>
			el.setSelectionRange(index, index), index);
	await page.keyboard.type(text);
}

/** The text with `text` added at the end of its first line. */
function endOfFirstLine(value: string, text: string): string {
	const i = value.indexOf("\n");
	return value.slice(0, i) + text + value.slice(i);
}

async function serverState(page: Page) {
	return (await page.request.get(url + "state")).json();
}

async function serverValue(page: Page): Promise<string> {
	return (await serverState(page)).value;
}

// The tests share one server, so each starts from whatever the last left.
test.describe.configure({mode: "serial"});

test.describe("Collaboration server", () => {
	test("edits reach every client through the server", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		const start = await value(a);
		expect(await value(b)).toBe(start);
		await typeAt(a, 0, "A: ");
		await expect.poll(() => value(b)).toBe("A: " + start);
		await typeAt(b, ("A: " + start).indexOf("\n"), "B!");
		const both = endOfFirstLine("A: " + start, "B!");
		await expect.poll(() => value(a)).toBe(both);
		await expect.poll(() => serverValue(a)).toBe(both);
	});

	test("edits made offline arrive when the client reconnects", async ({
		browser,
	}) => {
		const a = await client(browser);
		const b = await client(browser);
		const start = await value(a);
		await b.getByRole("button", {name: "Go offline"}).click();
		await expect(b.locator(".status")).toContainText("Offline");
		await typeAt(a, 0, "online ");
		await typeAt(b, start.indexOf("\n"), " offline");
		await expect(b.locator(".status")).toContainText("unsent");
		await expect.poll(() => value(a)).toBe("online " + start);
		expect(await value(b)).toBe(endOfFirstLine(start, " offline"));
		await b.getByRole("button", {name: "Go online"}).click();
		const merged = endOfFirstLine("online " + start, " offline");
		await expect.poll(() => value(b)).toBe(merged);
		await expect.poll(() => value(a)).toBe(merged);
	});

	test("a new client joins from a snapshot", async ({browser}) => {
		const a = await client(browser);
		await typeAt(a, 0, "x");
		const expected = await value(a);
		await expect.poll(() => serverValue(a)).toBe(expected);
		const c = await client(browser);
		expect(await value(c)).toBe(expected);
	});

	test("undo takes back only this client's edits", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		const start = await value(a);
		await typeAt(a, 0, "mine ");
		await expect.poll(() => value(b)).toBe("mine " + start);
		await typeAt(b, ("mine " + start).indexOf("\n"), " theirs");
		await expect
			.poll(() => value(a))
			.toBe(endOfFirstLine("mine " + start, " theirs"));
		await a.getByRole("button", {name: "Undo"}).click();
		await expect.poll(() => value(b)).toBe(endOfFirstLine(start, " theirs"));
		await expect.poll(() => value(a)).toBe(endOfFirstLine(start, " theirs"));
	});

	test("the server trims what every client has", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		await typeAt(a, 0, "t");
		await expect.poll(() => value(b)).toContain("t");
		// Clients report every 2 seconds; clients from earlier tests which
		// disconnected are forgotten after the grace period.
		await expect
			.poll(async () => (await serverState(a)).size, {timeout: 20_000})
			.toBe(0);
		expect((await serverState(a)).messages).toBe(0);
		// Trimming changes nothing that can be seen.
		await typeAt(b, 0, "u");
		await expect.poll(() => value(a)).toMatch(/^ut/);
	});

	test("a client away too long rejoins from a snapshot", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		await b.getByRole("button", {name: "Go offline"}).click();
		await typeAt(b, 0, "lost ");
		await typeAt(a, 0, "kept ");
		// Past the grace period of 4 seconds, and the sweep after it.
		await a.waitForTimeout(9_000);
		await b.getByRole("button", {name: "Go online"}).click();
		await expect(b.locator(".notice")).toContainText(
			"5 offline edits were dropped",
		);
		await expect.poll(() => value(b)).toBe(await value(a));
		expect(await value(a)).not.toContain("lost");
	});
});
