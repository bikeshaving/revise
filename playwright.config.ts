import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

import {defineConfig} from "@playwright/test";

// PORT lets several checkouts run the suite at once without sharing a server.
const port = Number(process.env.PORT) || 3456;
// The collaboration server example, which the server tests run against.
export const serverPort = port + 1;

export default defineConfig({
	testDir: "./e2e",
	use: {baseURL: `http://localhost:${port}`},
	webServer: [
		{
			command: "bun e2e/fixtures/serve.ts",
			url: `http://localhost:${port}`,
			reuseExistingServer: true,
		},
		{
			command: "bun examples/server/server.ts",
			url: `http://localhost:${serverPort}/d/demo/state`,
			env: {
				PORT: String(serverPort),
				NODE_PATH: "website/node_modules",
				GRACE: "4000",
				CHECKPOINT: "1000",
				DATA: join(mkdtempSync(join(tmpdir(), "revise-")), "documents.db"),
			},
			// A fresh server for each run: the tests expect its starting text.
			reuseExistingServer: false,
		},
	],
});
