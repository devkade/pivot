import type { SourceContext } from "./context.ts";
import type { StartResult } from "./handle.ts";
import type { HealthEntry } from "./health.ts";
import type { ThreadKey } from "./thread.ts";
import type { Receive, Trigger } from "./trigger.ts";

// Inbound (issue 04 splits this out of today's fused MessengerExtension; sketch.ts's surface.ts). The core calls
// `start` once and every Trigger this surface produces arrives through `receive`. Resolves once listening; the same
// Trigger twice is harmless (the core dedupes by entry + triggerId).
export interface TriggerAPI {
  // For identity migration (structure 03, compose.ts's `identity` map) and the health board's label; the entry id is
  // the real identity (02), this is only the package's own declared name (so two Discord entries both say "discord").
  readonly name?: string;
  start(receive: Receive, context: SourceContext): Promise<StartResult>;
  // Pure, synchronous, no I/O: the Threads the Trigger's text points at, first occurrence order. Was `extractReferences`.
  references?(trigger: Trigger): readonly ThreadKey[];
  // Reading earlier messages: a Thread question, not a sending one, so it lives here and not on ChannelAPI. Was
  // `threadContext`. The newest `limit` messages, oldest first (bot messages included).
  context?(threadKey: ThreadKey, options?: { readonly limit?: number }): Promise<readonly Trigger[]>;
  health?(): readonly HealthEntry[];
}
