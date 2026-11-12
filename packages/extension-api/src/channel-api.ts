import type { MessengerExtension } from "./extension.ts";

// Fused with TriggerAPI for this pass, for the same reason (see trigger-api.ts). Issue 04 splits the outbound half
// (send, openThread, homeThread, attachable) out of today's MessengerExtension into this interface on its own.
export type ChannelAPI = MessengerExtension;
