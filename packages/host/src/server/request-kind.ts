// What a person's HTTP request becomes: the Request union, and the two Records over its kinds that say what each one may
// do. The parser (request.ts) and the two route tables (get-route.ts, post-route.ts) both read this module, so a table
// can name the union without the union's module importing a table back.
import type { ConversationRef, InboxAction, InboxReportRef, InputChoice, InputMode, TicketStatus } from "@pivot/core";
import type { EntryId, WebhookRoute } from "@pivot/extension-api";
import type { THINKING_LEVELS } from "../config.ts";
import type { ModelChoice } from "../config.ts";
import type { Scope } from "../panels/entries-panel.ts";
import type { Role } from "../panels/models-panel.ts";
import type { UpdateAction } from "../panels/update-apply.ts";
import type { CompactionRequest } from "./compaction-route.ts";

/** One of the host's `THINKING_LEVELS`, as a request names it. */
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/** One request a person or a push sender made, as the server hands it to its routes. */
export type Request =
  | { readonly kind: "asset"; readonly name: string }
  | { readonly kind: "entries" }
  | { kind: "settings"; entry: string }
  | { kind: "settings-write"; entry: string; body: Record<string, unknown> }
  | { kind: "intent-status"; entry: string; key: string; requestId: string }
  | { kind: "panel"; entry: string; key: string }
  | { kind: "approve" | "request"; entry: string; key: string; body: Record<string, unknown> }
  | { readonly kind: "entry"; readonly id: string; readonly enabled?: boolean; readonly scope?: Scope; readonly notify?: string; readonly preferences?: Record<string, unknown> }
  | { readonly kind: "access" }
  // This tree's stand against its update channel: read-only, and nothing an update would do.
  | { readonly kind: "update"; readonly requestId?: string }
  // A person's update action: what the pull, the install and the page's build do, and the restart they then ask for.
  | { readonly kind: "update-write"; readonly action: UpdateAction }
  | { readonly kind: "health" }
  | { readonly kind: "tickets"; readonly status?: readonly TicketStatus[]; readonly cursor?: string; readonly limit?: number }
  // The Inbox: its marks, then one write to them. The action names the Ticket in the path and the Report or question in the body.
  | { readonly kind: "inbox" }
  | { readonly kind: "inbox-write"; readonly action: InboxAction; readonly mark?: boolean }
  | { readonly kind: "report"; readonly ticketId: string; readonly seq: number }
  | { readonly kind: "ticket"; readonly ticketId: string }
  // One file inside a Ticket's working folder, read-only. The path is relative to that folder and confined to it.
  | { readonly kind: "file"; readonly ticketId: string; readonly path: string }
  | { readonly kind: "main-file"; readonly path: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "history"; readonly conversation: ConversationRef; readonly before?: string; readonly limit?: number }
  | { readonly kind: "follow"; readonly conversation: ConversationRef; readonly after?: string; readonly blocks?: boolean }
  | { readonly kind: "agents"; readonly conversation?: ConversationRef }
  | { readonly kind: "agent"; readonly conversation: ConversationRef }
  | { readonly kind: "models" }
  | {
      readonly kind: "model";
      readonly role: Role;
      readonly model?: ModelChoice;
      readonly thinkingLevel?: ThinkingLevel | null;
    }
  // How a person's own message reaches a turn that is already going, read from the settings file and written back to it.
  | { readonly kind: "host-usage" }
  | { readonly kind: "model-usage"; readonly days: 1 | 7 | 30 }
  | { readonly kind: "input" }
  | { readonly kind: "input-mode"; readonly mode: InputMode }
  | { readonly kind: "jobs" }
  | { readonly kind: "kill-job"; readonly jobId: string }
  // A person closes an answer that never arrived: the core's `dismissReceipt`. Nothing is sent.
  | { readonly kind: "dismiss-receipt"; readonly messageId: string }
  | { readonly kind: "abort"; readonly target: "main" }
  // A person's `/clear`: Main's context starts over, and nothing durable is dropped (the console's /clear command).
  | { readonly kind: "clear"; readonly requestId: string }
  // A person takes one of their own messages back while it still waits: Main's relay, or a Ticket's delivery.
  | { readonly kind: "withdraw"; readonly ticketId?: string; readonly clientMessageId: string }
  | CompactionRequest
  // A person stops one Ticket for good: the core's `stop`, the call Main's stop_ticket makes.
  | { readonly kind: "stop-ticket"; readonly ticketId: string }
  // A message to Main, optionally about one Ticket and, from a Report's own document, about that one Report of it.
  | {
      readonly kind: "say";
      readonly mainQuestionId?: string;
      readonly mainOptionKey?: string;
      readonly text: string;
      readonly images?: readonly { readonly data: string; readonly mimeType: string }[];
      readonly clientMessageId: string;
      readonly ticketId?: string;
      readonly report?: InboxReportRef;
      // This one message's own mode (`input.mode`), or `other` for the opposite of the setting: the console's Option+Enter.
      readonly mode?: InputChoice;
    }
  | { readonly kind: "deliver"; readonly ticketId: string; readonly text: string; readonly clientMessageId: string; readonly mode?: InputChoice }
  // A person answers an Interview card without a Main turn: the ids close and one message reaches the Executor.
  | { readonly kind: "answer"; readonly reportSeq?: number; readonly ticketId: string; readonly answers: readonly { readonly questionId: string; readonly text: string }[]; readonly clientMessageId: string; readonly mode?: InputChoice }
  | {
      readonly kind: "configure";
      readonly conversation: ConversationRef;
      readonly model?: ModelChoice | null;
      readonly thinkingLevel?: ThinkingLevel | null;
    }
  | {
      readonly kind: "webhook";
      readonly entry: EntryId;
      readonly route: WebhookRoute;
      readonly method: "POST" | "GET";
      readonly path: string;
      readonly query: Readonly<Record<string, string>>;
      readonly headers: Readonly<Record<string, string | undefined>>;
      readonly raw: Uint8Array;
    };

/** A `Request`'s tag: the kind every table in the server is a Record over. */
export type RequestKind = Request["kind"];

/**
 * Whether a request changes Pivot's state. A person's write also needs an Origin (admit.ts); a push route has no Origin
 * by nature and is authenticated by the extension instead.
 */
export const WRITES: { readonly [K in RequestKind]: boolean } = {
  asset: false,
  entries: false,
  settings: false,
  "settings-write": true,
  panel: false,
  "intent-status": false,
  approve: true,
  request: true,
  entry: true,
  access: false,
  update: false,
  "update-write": true,
  health: false,
  tickets: false,
  inbox: false,
  "inbox-write": true,
  ticket: false,
  report: false,
  file: false,
  "main-file": false,
  tasks: false,
  history: false,
  follow: false,
  agents: false,
  agent: false,
  models: false,
  model: true,
  "host-usage": false,
  "model-usage": false,
  input: false,
  "input-mode": true,
  jobs: false,
  "kill-job": true,
  "dismiss-receipt": true,
  abort: true,
  clear: true,
  compaction: false,
  compact: true,
  "abort-compaction": true,
  "stop-ticket": true,
  say: true,
  deliver: true,
  answer: true,
  configure: true,
  withdraw: true,
  webhook: true,
};

/**
 * Who may call a request. "person" is someone at a browser or a script on the machine (loopback Host, or the tailnet
 * allowlist); "push" is an outside system whose sender the extension proves. A Funnel door admits push only.
 */
export const AUTH: { readonly [K in RequestKind]: "person" | "push" } = {
  asset: "person",
  entries: "person",
  settings: "person",
  "settings-write": "person",
  panel: "person",
  "intent-status": "person",
  approve: "person",
  request: "person",
  entry: "person",
  access: "person",
  update: "person",
  "update-write": "person",
  health: "person",
  tickets: "person",
  inbox: "person",
  "inbox-write": "person",
  ticket: "person",
  report: "person",
  file: "person",
  "main-file": "person",
  tasks: "person",
  history: "person",
  follow: "person",
  agents: "person",
  agent: "person",
  models: "person",
  model: "person",
  "host-usage": "person",
  "model-usage": "person",
  input: "person",
  "input-mode": "person",
  jobs: "person",
  "kill-job": "person",
  "dismiss-receipt": "person",
  abort: "person",
  clear: "person",
  compaction: "person",
  compact: "person",
  "abort-compaction": "person",
  "stop-ticket": "person",
  say: "person",
  deliver: "person",
  answer: "person",
  configure: "person",
  withdraw: "person",
  webhook: "push",
};
