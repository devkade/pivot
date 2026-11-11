import type { Conversation, Harness, Task } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { MessengerExtension } from "@pivot/extension-api";
import type { PivotExtensionTable } from "@pivot/extension-api/chord";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { ConsoleCore } from "./api.ts";
import type { PivotEvent } from "./events.ts";
import type { ExecutorSet } from "./executors.ts";
import type { FailpointName } from "./failpoints.ts";
import type { PivotCoreOptions } from "./options.ts";
import type { TicketSpans } from "./telemetry.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

export type TicketTask = Task<TicketInput, TicketCheckpoint, TicketResult, object>;

// What the read model needs, so a read-only caller can supply it without a running Pivot.
export type ReadRuntime = Pick<Runtime, "harness" | "now">;

export interface Runtime {
  readonly harness: Harness;
  // The zone the read tools render times in; always set on a running core (falls back to UTC).
  readonly timeZone: string;
  readonly root: Conversation;
  readonly options: PivotCoreOptions;
  readonly now: () => number;
  readonly telemetry: TelemetryContext;
  readonly spans: TicketSpans;
  readonly ticketTask: TicketTask;
  failpoint(name: FailpointName): Promise<void>;
  readonly api: ConsoleCore;
  // Delivery ledger entries handed to the extension since this open, as `<taskId>:<key>`. Empty after a reopen, so Recovery
  // re-drives every entry of the open period (the extension dedupes by key).
  readonly driven: Set<string>;
  // Ticket tasks whose Assignment reached `extension.start` since this open: only then may a delivery reach the extension.
  readonly started: Set<number>;
  // Forwards a non-fatal failure outside a task to `PivotCoreOptions.onReport`.
  reportExtension(error: unknown): void;
  emit(event: PivotEvent): void;
  extensionTable(): PivotExtensionTable;
  messenger(name: string): MessengerExtension | undefined;
  readonly executors: ExecutorSet;
  lock<T>(key: string, body: () => Promise<T>): Promise<T>;
  ticketOfConversation(id: ConversationId): Promise<string | undefined>;
}
