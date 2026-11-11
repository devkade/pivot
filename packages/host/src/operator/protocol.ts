import type {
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
// The Source extension name of what the operator says; no messenger is registered for it.
export const OPERATOR_EXTENSION = "operator";
export const OPERATOR_HOME_THREAD = "operator:home";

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
