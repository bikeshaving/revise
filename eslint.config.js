import config from "@b9g/eslint-config";

export default [
	{
		ignores: [
			"**/node_modules/",
			"**/dist/",
			"coverage/",
			"test-results/",
			"website/",
		],
	},
	...config,
];
