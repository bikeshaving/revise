/**
 * What the server and its clients send each other over a WebSocket.
 *
 * Edits travel as binary frames: each direction of a connection is one
 * stream of the binary format in `@b9g/revise/format.js`, which starts afresh
 * with each connection, so a keystroke takes a few bytes. The same streams
 * carry presence: where each person's selection is. Everything else is JSON,
 * in text frames.
 *
 * The handshake: a client opens a connection and sends `hello`, and sends
 * nothing else until the server's `welcome`. Then each side sends edits as
 * they happen. Every couple of seconds the client reports its `version`, and
 * the server replies with its own: the server trims with the reports, and the
 * client drops edits the server has confirmed and treats the silence of a
 * connection which has stopped replying as a lost connection.
 */
import type {EditId, StateSnapshot, StateVersion} from "@b9g/revise/state.js";

/** Bumped whenever the messages below change incompatibly. */
export const PROTOCOL = 7;

/**
 * The first message on every connection is a hello. A new client sends no
 * id, and is given one with a snapshot to start from. A client which
 * reconnects, after any length of time, sends its id and what it has, and
 * is sent what it missed, as edits after the welcome.
 */
export type ToServer =
	{
		type: "hello";
		protocol: number;
		id?: string;
		version?: StateVersion;
		reach?: EditId;

		/**
		 * The client joined from a snapshot which had been trimmed, and has come
		 * across an edit made before some of what was trimmed. It needs all of
		 * the edits, as a snapshot, to carry on from.
		 */
		whole?: boolean;
	} |

	/**
	 * What the client has integrated, and the oldest edit its undo could
	 * still revert, which the server must keep.
	 */
	{type: "version"; version: StateVersion; reach?: EditId};

export type ToClient =
	{type: "welcome"; id: string; snapshot: StateSnapshot} |
	{
		type: "welcome";
		id: string;

		/** What the server has, so the client can resend what it lacks. */
		version: StateVersion;
	} |

	/** The client speaks another version of the protocol. */
	{type: "refused"; reason: string} |

	/** What the server has integrated, in reply to a version. */
	{type: "version"; version: StateVersion};

/** Whether a version includes the edit with the given id. */
export function covers(version: StateVersion, [
	clock,
	site,
]: [number, string]): boolean {
	return (version[site] ?? 0) >= clock;
}

/** Whether one version includes everything another does. */
export function includes(version: StateVersion, other: StateVersion): boolean {
	for (const site in other) {
		if ((version[site] ?? 0) < other[site]) {
			return false;
		}
	}

	return true;
}
