import type { Conversation, Harness, Task } from "@earendil-works/pi-durable";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Activity, ChannelAPI, ReplyPolicy, TriggerAPI } from "@pivot/extension-api";
import type { PivotExtensionTable } from "@pivot/extension-api/chord";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import type { ConsoleCore } from "./api.ts";
import type { PivotEvent } from "./events.ts";
import type { ExecutorSet } from "./executors.ts";
import type { FailpointName } from "./failpoints.ts";
import type { PivotCoreOptions } from "./options.ts";
import type { Observations } from "./observe.ts";
import type { TicketSpans } from "./telemetry.ts";
import type { TicketCheckpoint, TicketInput, TicketResult } from "./ticket-types.ts";

export type TicketTask = Task<TicketInput, TicketCheckpoint, TicketResult, object>;
export type OpeningInput = { ticketId: string; source: TicketInput["source"]; triggerId: string; threadKey: string; entry: string; title: string; open: boolean };
export type OpeningTask = Task<OpeningInput, { phase: "open" }, null, object>;

// What the read model needs, so a read-only caller can supply it without a running Pivot.
export type ReadRuntime = Pick<Runtime, "harness" | "now"> & { readonly options?: Pick<PivotCoreOptions, "builtinExecutor"> };

export interface Runtime {
  readonly harness: Harness;
  // The zone the read tools render times in; always set on a running core (falls back to UTC).
  readonly timeZone: string;
  readonly root: Conversation;
  readonly replyPolicy?: ReplyPolicy | undefined;
  readonly options: PivotCoreOptions;
  readonly now: () => number;
  readonly telemetry: TelemetryContext;
  // The investigation records (#695), recorded from the commits they describe.
  readonly observations: Observations;
  readonly spans: TicketSpans;
  readonly ticketTask: TicketTask;
  readonly openingTask: OpeningTask;
  failpoint(name: FailpointName): Promise<void>;
  readonly api: ConsoleCore;
  // Delivery ledger entries handed to the extension since this open, as `<taskId>:<key>`. Empty after a reopen, so Recovery
  // re-drives every entry of the open period (the extension dedupes by key).
  readonly driven: Set<string>;
  // Ticket tasks whose Assignment reached `extension.start` since this open: only then may a delivery reach the extension.
  readonly started: Set<number>;
  // Forwards a non-fatal failure outside a task to `PivotCoreOptions.onReport`.
  reportExtension(error: unknown): void;
  publish(event: Activity): void;
  emit(event: PivotEvent): void;
  extensionTable(): PivotExtensionTable;
  // Replaces `rt.messenger(name)` (issue 04): a Trigger and a Channel are two separate interfaces now, so the core
  // reaches each apart instead of through one fused messenger.
  trigger(name: string): TriggerAPI | undefined;
  channel(name: string): ChannelAPI | undefined;
  // The entry a new Thread answers through when its own source has none (`composed.homeChannel`, issue 05): `config.home.channel`
  // if the settings file names one, else the single channel entry, else undefined, a report and not a failure.
  homeChannel(): string | undefined;
  readonly executors: ExecutorSet;
  lock<T>(key: string, body: () => Promise<T>): Promise<T>;
  ticketOfConversation(id: ConversationId): Promise<string | undefined>;
}
