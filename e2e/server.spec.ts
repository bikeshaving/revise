import {spawn} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import {expect, test} from "@playwright/test";
import type {Browser, Page} from "@playwright/test";

import {verifyHistory} from "../src/format.ts";

const port = (Number(process.env.PORT) || 3456) + 1;
const url = `http://localhost:${port}/d/demo/`;

/** A client in its own browser context, as a separate person would be. */
/** The clients opened by the current test, closed after it. */
const opened: Page[] = [];

async function client(browser: Browser): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	opened.push(page);
	await page.goto(url);
	await expect(page.locator("main")).toHaveAttribute("data-connected", "true");
	return page;
}

function value(page: Page): Promise<string> {
	return page.locator("content-area").evaluate((el: any) => el.value);
}

async function typeAt(page: Page, index: number, text: string): Promise<void> {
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

/** Waits until every page has the same text, containing each of `parts`. */
async function converged(
	pages: Page[],
	parts: string[],
	timeout = 15_000,
): Promise<string> {
	await expect
		.poll(
			async () => {
				const values = await Promise.all(pages.map(value));
				return (
					values.every((v) => v === values[0]) &&
					parts.every((part) => values[0].includes(part))
				);
			},
			{timeout},
		)
		.toBe(true);
	return value(pages[0]);
}

async function serverState(
	page: Page,
): Promise<{value: string; size: number; history: number; clients: number}> {
	return (await page.request.get(url + "state")).json();
}

async function serverValue(page: Page): Promise<string> {
	return (await serverState(page)).value;
}

// The tests share one server, so each starts from whatever the last left.
test.describe.configure({mode: "serial"});

test.afterEach(async () => {
	for (const page of opened.splice(0)) {
		await page.context().close();
	}
});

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
		await expect(b.locator(".status")).toContainText("unconfirmed");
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
		// disconnected are forgotten after the grace period. The edit which a
		// can still undo stays.
		await expect
			.poll(async () => (await serverState(a)).size, {timeout: 20_000})
			.toBe(1);
		// Trimming changes nothing that can be seen.
		await typeAt(b, 0, "u");
		await expect.poll(() => value(a)).toMatch(/^ut/);
	});

	test("a client away for any length of time merges its offline edits", async ({
		browser,
	}) => {
		const a = await client(browser);
		const b = await client(browser);
		await b.getByRole("button", {name: "Go offline"}).click();
		await typeAt(b, 0, "late ");
		await typeAt(a, 0, "kept ");
		await expect.poll(async () => serverValue(b)).toMatch(/^kept /);
		// a leaves, so nothing it could undo holds trimming back. Past the
		// grace period of 4 seconds, the server stops waiting for a and b, and
		// trims what b has not seen.
		await a.context().close();
		await expect
			.poll(async () => (await serverState(b)).size, {timeout: 20_000})
			.toBe(0);
		await b.getByRole("button", {name: "Go online"}).click();
		const c = await client(browser);
		const merged = await converged([b, c], ["late ", "kept "]);
		expect(merged).toMatch(/^(late kept |kept late )/);
	});

	test("latency and jitter delay edits but lose none", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		for (const page of [a, b]) {
			await page.getByLabel("Latency").fill("400");
			await page.getByLabel("Jitter").fill("300");
		}
		await typeAt(a, 0, "slow ");
		await typeAt(b, 0, "steady ");
		await converged([a, b], ["slow ", "steady "]);
	});

	test("killing the connection mid-flight loses no edits", async ({
		browser,
	}) => {
		const a = await client(browser);
		const b = await client(browser);
		await a.getByLabel("Latency").fill("1500");
		await typeAt(a, 0, "inflight ");
		// a's edits are still on their way up when the connection dies.
		await expect(a.locator(".in-flight")).not.toContainText("↑0");
		await a.getByRole("button", {name: "Kill connection"}).click();
		await a.getByLabel("Latency").fill("0");
		await expect(a.locator("main")).toHaveAttribute("data-connected", "true", {
			timeout: 15_000,
		});
		expect(await converged([a, b], ["inflight "])).toMatch(/^inflight /);
	});

	test("a client which joined after a trim takes an edit from before it", async (
		{browser},
	) => {
		test.setTimeout(60_000);
		const a = await client(browser);
		await typeAt(a, 0, "one ");
		await expect(a.locator(".status")).not.toContainText("unconfirmed");
		await a.getByRole("button", {name: "Go offline"}).click();
		await typeAt(a, 0, "offline ");
		// Someone else writes, and leaves, and the server forgets them both.
		const b = await client(browser);
		await typeAt(b, 0, "two ");
		await expect(b.locator(".status")).not.toContainText("unconfirmed");
		await b.context().close();
		opened.splice(opened.indexOf(b), 1);
		await expect
			.poll(async () => (await serverState(a)).size, {timeout: 20_000})
			.toBe(0);
		const c = await client(browser);
		await typeAt(c, (await value(c)).length - 1, " mine");
		await a.getByRole("button", {name: "Go online"}).click();
		const text = await converged([a, c], ["offline ", "one ", "two ", " mine"]);
		await expect.poll(() => serverValue(a)).toBe(text);
		// It is the same copy as before, with its undo history.
		await c.getByRole("button", {name: "Undo"}).click();
		await expect.poll(() => value(a)).toBe(text.replace(" mine", ""));
		await expect.poll(() => value(c)).toBe(text.replace(" mine", ""));
	});

	test("the history is signed, and says how its text arrived", async ({
		browser,
	}) => {
		const a = await client(browser);
		await typeAt(a, 0, "typed ");
		const key = (await (await a.request.get(url + "key")).json()).key;
		// The server signs a checkpoint every second.
		await expect
			.poll(
				async () => {
					const bytes = await (await a.request.get(url + "history")).body();
					const {messages, checkpoints, covered} = await verifyHistory(bytes);
					const signed = checkpoints.every((checkpoint) =>
						Buffer.from(checkpoint.key).toString("hex") === key);
					const typed = messages.filter((message) =>
						message.source === "type" && message.time !== undefined);
					return signed && covered === messages.length && typed.length >= 6;
				},
				{timeout: 10_000},
			)
			.toBe(true);
	});

	test("each client sees where the others are", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		const name = await a.locator("header strong").innerText();
		const caret = b.locator(`.caret[data-peer="${name}"]`);
		await typeAt(a, 0, "here");
		await expect(caret).toHaveCount(1);
		const x = async () => (await caret.boundingBox())!.x;
		const start = await x();
		await a.keyboard.type("!!");
		await expect.poll(x).toBeGreaterThan(start);
		// It moves with the text which someone else puts before it.
		const typed = await x();
		await typeAt(b, 0, ">>> ");
		await expect.poll(x).toBeGreaterThan(typed);
		await a.keyboard.press("Shift+ArrowLeft");
		await expect(b.locator(`.range[data-peer="${name}"]`)).toHaveCount(1);
		// Someone who joins later sees it too, until it leaves.
		const c = await client(browser);
		await expect(c.locator(`.caret[data-peer="${name}"]`)).toHaveCount(1);
		await a.getByRole("button", {name: "Go offline"}).click();
		await expect(caret).toHaveCount(0);
		await a.getByRole("button", {name: "Go online"}).click();
		await expect(caret).toHaveCount(1);
	});

	test("a frozen connection is noticed and replaced", async ({browser}) => {
		const a = await client(browser);
		const b = await client(browser);
		await a.getByLabel("Freeze").check();
		await typeAt(a, 0, "frozen ");
		await typeAt(b, 0, "warm ");
		// The socket stays open, but nothing gets through, and after a few
		// seconds without a reply the client gives up on it.
		await expect(a.locator("main")).toHaveAttribute("data-connected", "false", {
			timeout: 15_000,
		});
		await a.getByLabel("Freeze").uncheck();
		await expect(a.locator("main")).toHaveAttribute("data-connected", "true", {
			timeout: 40_000,
		});
		await converged([a, b], ["frozen ", "warm "]);
	});
});

test.describe("Reviewing the history", () => {
	const open = async (browser: Browser, name: string): Promise<Page> => {
		const page = await (await browser.newContext()).newPage();
		opened.push(page);
		await page.goto(`http://localhost:${port}/d/${name}/`);
		await expect(page.locator("main")).toHaveAttribute(
			"data-connected",
			"true",
		);
		return page;
	};
	const review = async (page: Page): Promise<void> => {
		await page.getByRole("button", {name: "Review changes"}).click();
		await expect(page.locator(".review")).toBeVisible();
	};

	test("a change can be rejected, and the rejection undone", async ({
		browser,
	}) => {
		const a = await open(browser, "review");
		const b = await open(browser, "review");
		const start = await value(a);
		await typeAt(a, 0, "Hello. ");
		await typeAt(
			b,
			(await converged([a, b], ["Hello. "])).indexOf("\n"),
			" Bye.",
		);
		const both = await converged([a, b], ["Hello. ", " Bye."]);

		await review(b);
		const changes = b.locator(".changes li");
		await expect(changes).toHaveCount(2);
		await expect(changes.nth(0)).toContainText("Added “Hello.”");
		await expect(changes.nth(1)).toContainText("Added “Bye.”");
		await expect(b.locator(".reviewed ins")).toHaveText(["Hello. ", " Bye."]);

		await changes.nth(0).getByRole("button", {name: "Reject"}).click();
		await expect.poll(() => value(a)).toBe(endOfFirstLine(start, " Bye."));
		await expect(changes).toHaveCount(1);
		await b.locator(".notice").getByRole("button", {name: "Undo"}).click();
		await expect.poll(() => value(a)).toBe(both);
		await expect(changes).toHaveCount(2);

		// What others type meanwhile shows up as well.
		await typeAt(a, both.length, "More");
		await expect(changes).toHaveCount(3);
		await b.getByRole("button", {name: "Back to editing"}).click();
		await converged([a, b], ["More"]);
	});

	test("the timeline shows the text as it was", async ({browser}) => {
		const a = await open(browser, "timeline");
		const start = await value(a);
		await typeAt(a, 0, "12345");
		await expect(a.locator(".status")).not.toContainText("unconfirmed");
		await review(a);
		const to = a.getByRole("slider", {name: "Compare to"});
		await to.focus();
		await a.keyboard.press("ArrowLeft");
		await a.keyboard.press("ArrowLeft");
		await expect(a.locator(".reviewed ins")).toHaveText(["123"]);
		await expect(a.getByRole("button", {name: "Reject"})).toHaveCount(0);
		await a.getByRole("button", {name: "Who wrote what"}).click();
		await expect(a.locator(".reviewed")).toHaveText("123" + start);
		await expect(a.locator(".reviewed span")).toHaveCount(2);
	});

	test("a change which the page has trimmed can be rejected", async ({
		browser,
	}) => {
		test.setTimeout(60_000);
		const a = await open(browser, "trimmed");
		const start = await value(a);
		await typeAt(a, 0, "Old. ");
		await expect(a.locator(".status")).not.toContainText("unconfirmed");
		await a.context().close();
		opened.splice(opened.indexOf(a), 1);

		// Once its author is forgotten, the server lets go of the edits.
		const b = await open(browser, "trimmed");
		await expect
			.poll(
				async () => (await (await b.request.get(
					`http://localhost:${port}/d/trimmed/state`,
				)).json()).size,
				{timeout: 30_000},
			)
			.toBe(0);
		const c = await open(browser, "trimmed");
		await typeAt(c, 0, "New. ");
		await converged([b, c], ["New. Old. "]);
		await review(c);
		await c.locator(".changes li", {hasText: "Old."})
			.getByRole("button", {name: "Reject"})
			.click();
		await expect.poll(() => value(b), {timeout: 15_000}).toBe("New. " + start);
		await expect(c.locator(".changes li")).toHaveCount(1);

		// Undo still works, for the rejection and what came before it.
		await c.locator(".notice").getByRole("button", {name: "Undo"}).click();
		await expect.poll(() => value(b)).toBe("New. Old. " + start);
		await c.getByRole("button", {name: "Undo", exact: true}).first().click();
		await expect.poll(() => value(b)).not.toContain("New. ");
	});
});

test.describe("Collaboration server with a data file", () => {
	test("clients carry on across a restart", async ({browser}) => {
		test.setTimeout(90_000);
		const restartPort = port + 50;
		const data = join(mkdtempSync(join(tmpdir(), "revise-")), "documents.db");
		const start = () => {
			const child = spawn(
				"bun",
				["examples/server/server.ts"],
				{
					env: {
						...process.env,
						PORT: String(restartPort),
						DATA: data,
						NODE_PATH: "website/node_modules",
					},
					stdio: "ignore",
				},
			);
			return child;
		};
		const ready = async (page: Page) => {
			await expect
				.poll(
					async () => (await page
						.request.get(`http://localhost:${restartPort}/d/demo/state`)
						.catch(() => null))?.ok() ?? false,
					{timeout: 20_000},
				)
				.toBe(true);
		};

		let server = start();
		try {
			const a = await (await browser.newContext()).newPage();
			await ready(a);
			await a.goto(`http://localhost:${restartPort}/d/demo/`);
			await expect(a.locator("main")).toHaveAttribute("data-connected", "true");
			await typeAt(a, 0, "before ");
			await expect
				.poll(
					async () => (await (await a.request.get(
						`http://localhost:${restartPort}/d/demo/state`,
					)).json()).history,
				)
				.toBe("before ".length + 1);
			server.kill();
			await expect(a.locator("main")).toHaveAttribute(
				"data-connected",
				"false",
				{timeout: 10_000},
			);
			// Typed while the server is down.
			await typeAt(a, (await value(a)).indexOf("\n"), " during");
			server = start();
			await ready(a);
			await expect(a.locator("main")).toHaveAttribute(
				"data-connected",
				"true",
				{timeout: 40_000},
			);
			const expected = await value(a);
			expect(expected).toMatch(/^before .* during\n/);
			await expect
				.poll(
					async () => (await (await a.request.get(
						`http://localhost:${restartPort}/d/demo/state`,
					)).json()).value,
				)
				.toBe(expected);
			// A new client sees the same.
			const c = await (await browser.newContext()).newPage();
			await c.goto(`http://localhost:${restartPort}/d/demo/`);
			await expect(c.locator("main")).toHaveAttribute("data-connected", "true");
			expect(await value(c)).toBe(expected);
		} finally {
			server.kill();
		}
	});
});
