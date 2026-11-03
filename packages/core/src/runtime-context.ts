import type { Conversation, Harness, Task } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ExecutorPlugin, MessengerPlugin } from "@pivot/plugin-sdk";
import type { PivotPluginTable } from "@pivot/plugin-sdk/chord";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { S1aCore } from "./api.ts";
import type { FailpointName } from "./failpoints.ts";
import type { PivotCoreOptions } from "./options.ts";
import type { TicketSpans } from "./telemetry.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

export type TicketTask = Task<TicketInput, TicketCheckpoint, TicketResult, object>;

export interface Runtime {
  readonly harness: Harness;
  readonly root: Conversation;
  readonly options: PivotCoreOptions;
  readonly now: () => number;
  readonly telemetry: TelemetryContext;
  readonly spans: TicketSpans;
  readonly ticketTask: TicketTask;
  failpoint(name: FailpointName): Promise<void>;
  readonly api: S1aCore;
  pluginTable(): PivotPluginTable;
  messenger(name: string): MessengerPlugin | undefined;
  executor(): ExecutorPlugin;
  lock<T>(key: string, body: () => Promise<T>): Promise<T>;
  ticketOfConversation(id: ConversationId): Promise<string | undefined>;
}
