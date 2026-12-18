/**
 * An esbuild plugin which resolves `@b9g/revise` and `@b9g/crankeditable` to
 * their source in this repository, so the website shows the code in the
 * commit rather than a published release. Loaded through shovel.json.
 *
 * Bare imports from those source files, such as `@b9g/crank`, resolve from
 * the website's node_modules.
 */
import {fileURLToPath} from "node:url";
import {join, relative} from "node:path";

const website = fileURLToPath(new URL("..", import.meta.url));
const root = join(website, "..");

function isOutsideWebsite(path) {
	const rel = relative(website, path);
	return rel.startsWith("..");
}

export default function repositorySource() {
	return {
		name: "repository-source",
		setup(build) {
			build.onResolve({filter: /^@b9g\/revise(\/|$)/}, ({path}) => {
				let name = path.slice("@b9g/revise".length).replace(/^\//, "");
				name = name.replace(/\.js$/, "") || "contentarea";
				return {path: join(root, "src", `${name}.ts`)};
			});

			build.onResolve({filter: /^@b9g\/crankeditable(\/|$)/}, () => ({
				path: join(root, "packages/crankeditable/src/crank-editable.ts"),
			}));

			build.onResolve({filter: /^[^./]/}, (args) => {
				if (
					args.pluginData?.repositorySource ||
					!args.importer ||
					!isOutsideWebsite(args.importer)
				) {
					return undefined;
				}

				return build.resolve(args.path, {
					kind: args.kind,
					resolveDir: website,
					importer: args.importer,
					pluginData: {repositorySource: true},
				});
			});
		},
	};
}
