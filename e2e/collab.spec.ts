import {expect, test} from "@playwright/test";
import type {Locator, Page} from "@playwright/test";

const INITIAL = "The quick brown fox\njumps over the lazy dog.\n";
const PEERS = ["alice", "bob", "carol"];

function pane(page: Page, peer: string): Locator {
	return page.locator(`[data-peer="${peer}"]`);
}

async function value(page: Page, peer: string): Promise<string> {
	return pane(page, peer)
		.locator("content-area")
		.evaluate((el: any) => el.value);
}

async function values(page: Page): Promise<string[]> {
	return Promise.all(PEERS.map((peer) => value(page, peer)));
}

/** Focuses a pane and puts the caret at `index`. */
async function caret(page: Page, peer: string, index: number): Promise<void> {
	await pane(page, peer).locator("[contenteditable]").focus();
	await pane(page, peer)
		.locator("content-area")
		.evaluate((el: any, index: number) =>
			el.setSelectionRange(index, index), index);
}

async function synced(page: Page): Promise<string> {
	await expect(page.locator(".collab")).toHaveAttribute("data-synced", "true");
	const [first, ...rest] = await values(page);
	for (const other of rest) {
		expect(other).toBe(first);
	}

	return first;
}

test.describe("Collaboration demo", () => {
	test.beforeEach(async ({page}) => {
		await page.goto("/collab.html");
		await expect(page.locator("content-area")).toHaveCount(3);
		await page.getByLabel("Latency").fill("0");
	});

	test("edits made offline merge on reconnect", async ({page}) => {
		await page.getByLabel("Carol online").uncheck();

		await caret(page, "carol", "The quick brown fox".length);
		await page.keyboard.type(" CAROL");
		await caret(page, "alice", 0);
		await page.keyboard.type("ALICE ");

		// Alice reaches Bob, but neither reaches Carol nor Carol them.
		await expect.poll(() => value(page, "bob")).toBe("ALICE " + INITIAL);
		expect(await value(page, "alice")).toBe("ALICE " + INITIAL);
		expect(await value(page, "carol")).toBe(
			"The quick brown fox CAROL\njumps over the lazy dog.\n",
		);
		await expect(page.locator(".collab")).toHaveAttribute(
			"data-synced",
			"false",
		);

		await page.getByLabel("Carol online").check();
		expect(await synced(page)).toBe(
			"ALICE The quick brown fox CAROL\njumps over the lazy dog.\n",
		);
	});

	test("undo takes back only that pane's edits, everywhere", async ({page}) => {
		await page.getByLabel("Bob online").uncheck();
		await caret(page, "bob", INITIAL.length - 1);
		await page.keyboard.type(" Woof!");
		await caret(page, "alice", 0);
		await page.keyboard.type("ALICE ");
		await page.getByLabel("Bob online").check();
		expect(await synced(page)).toBe(
			"ALICE The quick brown fox\njumps over the lazy dog. Woof!\n",
		);

		await pane(page, "alice").getByRole("button", {name: "Undo"}).click();
		await expect.poll(() => value(page, "carol")).not.toContain("ALICE");
		expect(await synced(page)).toBe(
			"The quick brown fox\njumps over the lazy dog. Woof!\n",
		);

		await pane(page, "alice").getByRole("button", {name: "Redo"}).click();
		await expect.poll(() => value(page, "bob")).toContain("ALICE");
		expect(await synced(page)).toBe(
			"ALICE The quick brown fox\njumps over the lazy dog. Woof!\n",
		);

		// Bob's undo, from the keyboard, leaves Alice's edit in place.
		await pane(page, "bob").locator("[contenteditable]").focus();
		await page.keyboard.press("ControlOrMeta+z");
		await expect.poll(() => value(page, "alice")).not.toContain("Woof");
		expect(await synced(page)).toBe("ALICE " + INITIAL);
	});

	test("concurrent typing with jittery latency converges", async ({page}) => {
		await page.getByLabel("Latency").fill("1000");
		await caret(page, "alice", 0);
		await page.keyboard.type("Alice was here. ");
		// Alice's messages are still arriving while Bob types, ahead of his
		// caret, so his caret must move with them to keep his typing together.
		await pane(page, "bob").locator("[contenteditable]").focus();
		await pane(page, "bob")
			.locator("content-area")
			.evaluate((el: any) => {
				const index = el.value.indexOf("The quick") + "The quick".length;
				el.setSelectionRange(index, index);
			});
		await page.keyboard.type(" sly", {delay: 100});
		await pane(page, "carol").locator("[contenteditable]").focus();
		await pane(page, "carol")
			.locator("content-area")
			.evaluate((el: any) => {
				const index = el.value.indexOf("dog.") + "dog.".length;
				el.setSelectionRange(index, index);
			});
		await page.keyboard.type(" Zzz");
		expect(await synced(page)).toBe(
			"Alice was here. The quick sly brown fox\njumps over the lazy dog. Zzz\n",
		);
	});

	test("the caret moves with text which arrives before it", async ({page}) => {
		await page.getByLabel("Bob online").uncheck();
		await caret(page, "bob", "The quick".length);
		await page.keyboard.type(" sl");
		await caret(page, "alice", 0);
		await page.keyboard.type("ALICE ");
		// A click from script, so the focus and caret stay in Bob's pane.
		await caret(page, "bob", "The quick sl".length);
		await page.getByLabel("Bob online").evaluate((el: any) => el.click());
		await expect.poll(() => value(page, "bob")).toContain("ALICE");
		await page.keyboard.type("y");
		expect(await synced(page)).toBe(
			"ALICE The quick sly brown fox\njumps over the lazy dog.\n",
		);
	});

	test("messages delayed by latency stay in flight until delivered", async ({
		page,
	}) => {
		await page.getByLabel("Latency").fill("1000");
		await caret(page, "alice", 0);
		await page.keyboard.type("Hi ");
		await expect(page.locator(".collab-status")).toContainText("in flight");
		expect(await value(page, "bob")).toBe(INITIAL);
		expect(await synced(page)).toBe("Hi " + INITIAL);
	});
});
