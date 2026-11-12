import type { MessengerExtension } from "./extension.ts";

// Fused with ChannelAPI for this pass: the Discord package returns one object under both keys (today's
// MessengerExtension, unchanged). Issue 04 splits the inbound half (receive, context, references) out of it into
// this interface on its own.
export type TriggerAPI = MessengerExtension;
