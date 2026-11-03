import type { ThreadKey } from "./thread.ts";

// Ticket ids derive from (source instance, triggerId, index) (ADR 0004), so both fields must be stable across restarts.
export interface SourceInstance {
  readonly plugin: string;
  readonly instance: string;
}

export interface Author {
  readonly id: string;
  readonly name?: string;
}

export interface Trigger {
  readonly source: SourceInstance;
  readonly triggerId: string;
  // The first key is the primary Thread (ADR 0005).
  readonly threadKeys: readonly [ThreadKey, ...ThreadKey[]];
  readonly author: Author;
  readonly text: string;
  // Milliseconds since the Unix epoch.
  readonly receivedAt: number;
  // Platform data. The core stores it with the primary threadKey and text as the Trigger's entry data (e2). Replies are
  // routed by a per-Thread reply call, never by reading entries back: under `steer`, two Threads shared one answer entry.
  readonly raw: Readonly<Record<string, unknown>>;
}

// Resolves once the core has durably taken the Trigger, so a plugin may advance its cursor afterwards. Delivering the
// same Trigger twice is harmless: catch-up after a reconnect replays history and the core dedupes by source + triggerId.
export type Receive = (trigger: Trigger) => Promise<void>;
