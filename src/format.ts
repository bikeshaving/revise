/**
 * Messages as bytes, and histories of them as evidence: the binary format
 * which docs/format.md specifies, and the signed checkpoints it can hold.
 */
export {
	decodeMessages,
	encodeMessages,
	FORMAT_VERSION,
	FormatError,
	MessageDecoder,
	MessageEncoder,
} from "./internal/codec.js";
export type {
	Checkpoint,
	MessageDecoderOptions,
	MessageEncoderOptions,
} from "./internal/codec.js";
export type {EditId, StateMessage, StatePresence} from "./internal/message.js";
export {
	generateCheckpointKeys,
	HistoryChain,
	verifyHistory,
	verifySignature,
} from "./internal/provenance.js";
export type {VerifiedHistory} from "./internal/provenance.js";
