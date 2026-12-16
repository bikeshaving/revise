import {defineConfig} from "@playwright/test";

// PORT lets several checkouts run the suite at once without sharing a server.
const port = Number(process.env.PORT) || 3456;

export default defineConfig({
	testDir: "./e2e",
	use: {baseURL: `http://localhost:${port}`},
	webServer: {
		command: "bun e2e/fixtures/serve.ts",
		url: `http://localhost:${port}`,
		reuseExistingServer: true,
	},
});
