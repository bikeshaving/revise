/**
 * What the server and its clients send each other over a WebSocket, as JSON.
 *
 * The handshake: a client opens a connection and sends `hello`, and sends
 * nothing else until the server's `welcome`. Then each side sends edits as
 * they happen. Every couple of seconds the client reports its `version`, and
 * the server replies with its own: the server trims with the reports, and the
 * client drops edits the server has confirmed and treats the silence of a
 * connection which has stopped replying as a lost connection.
 */
import type {
	ReplicaId,
	ReplicaMessage,
	ReplicaSnapshot,
	ReplicaVersion,
} from "@b9g/revise/state.js";

/** Bumped whenever the messages below change incompatibly. */
export const PROTOCOL = 3;

/**
 * The first message on every connection is a hello. A new client sends no
 * id, and is given one with a snapshot to start from. A client which
 * reconnects, after any length of time, sends its id and what it has, and
 * is sent what it missed.
 */
export type ToServer =
	{
		type: "hello";
		protocol: number;
		id?: string;
		version?: ReplicaVersion;
		reach?: ReplicaId;
	} |

	/** An edit made by the client: sent once, and again after a reconnect. */
	{type: "edit"; message: ReplicaMessage} |

	/**
	 * What the client has integrated, and the oldest edit its undo could
	 * still revert, which the server must keep.
	 */
	{type: "version"; version: ReplicaVersion; reach?: ReplicaId};

export type ToClient =
	{type: "welcome"; id: string; snapshot: ReplicaSnapshot} |
	{
		type: "welcome";
		id: string;

		/** What the server has, so the client can resend what it lacks. */
		version: ReplicaVersion;

		/** The edits the client missed. */
		messages: ReplicaMessage[];
	} |

	/** The client speaks another version of the protocol. */
	{type: "refused"; reason: string} |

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

/** Whether one version includes everything another does. */
export function includes(
	version: ReplicaVersion,
	other: ReplicaVersion,
): boolean {
	for (const site in other) {
		if ((version[site] ?? 0) < other[site]) {
			return false;
		}
	}

	return true;
}
