/**
 * Bundles the e2e fixtures against this repository's source.
 *
 * The fixtures import `@b9g/revise` and `@b9g/crankeditable`. Resolved
 * normally, those come from the website's node_modules, which hold a published
 * release of revise, so the tests would check that release rather than the
 * code in this commit. Everything else, such as Crank, still resolves from the
 * website's node_modules (through NODE_PATH).
 */
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixtures = [
	"todo",
	"blockquote",
	"rerender",
	"core",
	"pending",
	"collab",
];

const result = await Bun.build({
	entrypoints: fixtures.map((name) =>
		join(root, "e2e/fixtures", `${name}.tsx`)),
	outdir: join(root, "e2e/fixtures/dist"),
	target: "browser",
	plugins: [
		{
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
		},
	],
});

if (!result.success) {
	for (const log of result.logs) {
		console.error(log);
	}

	process.exit(1);
}
