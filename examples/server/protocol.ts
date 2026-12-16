/**
 * What the server and its clients send each other over a WebSocket, as JSON.
 */
import type {
	ReplicaMessage,
	ReplicaSnapshot,
	ReplicaVersion,
} from "@b9g/revise/replica.js";

export type ToServer =

	/**
	 * Sent on every connection. A new client sends no site and is given one,
	 * with a snapshot to start from. A client which reconnects sends its site
	 * and version, and is sent the edits it missed.
	 */
	| {type: "hello"; site?: string; version?: ReplicaVersion} |

	/** An edit made by the client, sent once, and again after a reconnect. */
	{type: "edit"; message: ReplicaMessage} |

	/** What the client has integrated, so the server can trim its log. */
	{type: "version"; version: ReplicaVersion};

export type ToClient =
	{type: "welcome"; site: string; snapshot: ReplicaSnapshot} |
	{
		type: "welcome";
		site: string;

		/** What the server has, so the client can resend what it lacks. */
		version: ReplicaVersion;

		/** The edits the client missed. */
		messages: ReplicaMessage[];
	} |

	/** An edit from another client. */
	{type: "edit"; message: ReplicaMessage} |

	/** What the server has integrated, in reply to a version. */
	{type: "version"; version: ReplicaVersion};

/** Whether a version includes the edit with the given id. */
export function covers(version: ReplicaVersion, [
	clock,
	site,
]: [number, string]): boolean {
	return (version[site] ?? 0) >= clock;
}
