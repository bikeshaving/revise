import {createElement} from "@b9g/crank/crank.js";
import {renderer} from "@b9g/crank/dom.js";

import {CollabDemo} from "../../website/src/clients/collab-demo.tsx";

renderer.render(
	<CollabDemo initial={"The quick brown fox\njumps over the lazy dog.\n"} />,
	document.getElementById("root")!,
);
