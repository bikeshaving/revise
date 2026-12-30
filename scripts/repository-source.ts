/**
 * A Bun plugin which resolves `@b9g/revise` and `@b9g/crankeditable` to their
 * source in this repository, so that what it bundles runs the code in the
 * commit rather than a published release. Other packages, such as Crank,
 * resolve as usual (the e2e tests and examples set NODE_PATH to the
 * website's node_modules).
 */
import {join} from "node:path";
import {fileURLToPath} from "node:url";

import type {BunPlugin} from "bun";

const root = fileURLToPath(new URL("..", import.meta.url));

export const repositorySource: BunPlugin = {
	name: "repository-source",
	setup(build) {
		build.onResolve(
			{filter: /^@b9g\/revise\//},
			({path}) => ({
				path: join(
					root,
					"src",
					path.slice("@b9g/revise/".length).replace(/\.js$/, ".ts"),
				),
			}),
		);
		build.onResolve(
			{filter: /^@b9g\/crankeditable$/},
			() => ({
				path: join(root, "packages/crankeditable/src/crank-editable.ts"),
			}),
		);
	},
};
