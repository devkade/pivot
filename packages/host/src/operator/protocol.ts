import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type {
  AgentSettings,
  ConversationEntry,
  ConversationRef,
  CoreErrorCode,
  EntriesPage,
  HealthBoardEntry,
  ReceiveResult,
  TicketPage,
  TicketStatus,
  TicketView,
} from "@pivot/core";

// The operator protocol: frames of a 4-byte big-endian length and UTF-8 JSON over a Unix socket. A client needs only these types.

export const OPERATOR_PROTOCOL_VERSION = 1;
export const OPERATOR_MAX_FRAME_BYTES = 1024 * 1024;
export const OPERATOR_HELLO_TIMEOUT_MS = 5000;
// The Source extension name of what the operator says; no messenger is registered for it. Was "operator" before
// 03's migration (01, answer 3; the person is the user, ticket 12); the stored id is rewritten once, by the core.
export const OPERATOR_EXTENSION = "user";
export const OPERATOR_HOME_THREAD = "user:home";

export type OperatorErrorCode =
  | CoreErrorCode
  | "frame_too_large"
  | "bad_frame"
  | "hello_required"
  | "hello_timeout"
  | "unsupported_version"
  | "unknown_service"
  | "unknown_member"
  | "duplicate_id"
  | "too_many"
  | "cancelled"
  | "response_too_large"
  | "internal";

export interface OperatorErrorBody {
  readonly code: OperatorErrorCode;
  readonly message: string;
}

export type ClientMessage =
  | { readonly type: "hello"; readonly version: number }
  | { readonly type: "request"; readonly id: string; readonly call: { readonly service: string; readonly member: string; readonly args?: unknown } }
  | { readonly type: "cancel"; readonly id: string };

export type ServerMessage =
  | { readonly type: "hello"; readonly version: number; readonly serverId: string; readonly services: readonly string[] }
  | { readonly type: "hello_error"; readonly code: "unsupported_version" | "bad_frame"; readonly message: string; readonly supported: readonly number[] }
  | { readonly type: "response"; readonly id: string; readonly ok: true; readonly result: unknown }
  | { readonly type: "response"; readonly id: string; readonly ok: false; readonly error: OperatorErrorBody }
  | { readonly type: "update"; readonly id: string; readonly update: unknown }
  | { readonly type: "end"; readonly id: string; readonly reason?: string }
  | { readonly type: "error"; readonly code: OperatorErrorCode; readonly message: string };

// The services, by `<service>.<member>`.

export interface ChatSayArgs {
  readonly text: string;
  // Names this message: the Trigger id. Sending it again changes nothing and returns the original Disposition.
  readonly clientMessageId: string;
  // Absent: the operator's home thread. Given: the Ticket's own thread, for a Ticket the operator started.
  readonly ticketId?: string;
}
export type ChatSayResult = ReceiveResult;

export interface ChatHistoryArgs {
  readonly conversation: ConversationRef;
  readonly before?: string;
  readonly limit?: number;
}
export type ChatHistoryResult = EntriesPage;

// A message typed straight into a Ticket's Executor: no Main turn in between, and a Stopped Ticket refuses with
// ticket_stopped.
export interface ChatDeliverArgs {
  readonly ticketId: string;
  readonly text: string;
  // Names this message: the Trigger id. Sending it again hands nothing over twice and answers with the recorded delivery.
  readonly clientMessageId: string;
}
// `delivery` says `delivered` for a Ticket that was open and `resumed` for one that had ended; `status` is the Ticket's own
// state after the call.
export type ChatDeliverResult = ReceiveResult & { readonly ticketId: string; readonly status: TicketStatus };

export interface AgentConfigureArgs {
  readonly conversation: ConversationRef;
  // Absent changes nothing, null clears it. A model Pi's registry does not know is invalid_input.
  readonly model?: { readonly provider: string; readonly model: string } | null;
  // Clamped to what the model supports, so what comes back may be lower than what was asked for.
  readonly thinkingLevel?: ModelThinkingLevel | null;
}
export type AgentConfigureResult = AgentSettings;

export interface AgentSettingsArgs {
  readonly conversation: ConversationRef;
}
// null: a Ticket whose Executor conversation does not exist yet.
export type AgentSettingsResult = AgentSettings | null;

export interface AgentCatalogueEntry {
  readonly provider: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly thinkingLevels: readonly ModelThinkingLevel[];
  // USD per million tokens: pi-ai's calculateCost divides a model's cost rates by 1_000_000 before multiplying by a token count.
  readonly cost: { readonly input: number; readonly output: number };
}
export interface AgentCatalogueResult {
  readonly items: readonly AgentCatalogueEntry[];
}

export interface ChatFollowArgs {
  readonly conversation: ConversationRef;
  readonly after?: string;
}
// A subscription: after `response {subscribed: true}` come updates of this shape until `end`.
export interface ChatFollowUpdate {
  readonly entries: readonly ConversationEntry[];
}

export interface TicketsListArgs {
  readonly status?: TicketStatus | readonly TicketStatus[];
  readonly limit?: number;
  readonly cursor?: string;
}
export type TicketsListResult = TicketPage;

export interface TicketsGetArgs {
  readonly ticketId: string;
}
export type TicketsGetResult = TicketView;

// The Tickets that have not ended, with the count of every status.
export type TasksInspectResult = Pick<TicketPage, "items" | "total" | "counts" | "asOf">;

export interface HealthReadResult {
  readonly entries: readonly HealthBoardEntry[];
}
