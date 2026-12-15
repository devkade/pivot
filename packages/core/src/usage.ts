import type { Cursor, Storage } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";

// What `pnpm --filter @pivot/host run usage` reads (host usage.ts prints it): plain facts lifted from the stored entries, tasks and Trigger
// documents, which Durable keeps for ever, so the history goes back to an instance's first day. Read only, from a
// snapshot; nothing here opens a Harness or writes. Ids, names, counts, times and costs only: no message text.

export type UsageRole = "main" | "executor";

export interface UsageCall {
  readonly role: UsageRole;
  readonly conversationId: number;
  readonly ticketId?: string;
  readonly model: string;
  /** Request start, ms since the epoch. */
  readonly at: number;
  readonly durationMs: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cost: number;
  readonly stop: string;
  readonly responseId?: string;
  /** Since the previous response in the same conversation ended; absent on its first. */
  readonly idleGapMs?: number;
}

export interface UsageToolCall {
  readonly role: UsageRole;
  readonly ticketId?: string;
  readonly tool: string;
  readonly at: number;
  readonly durationMs?: number;
  readonly isError: boolean;
}

export interface UsageReport {
  readonly at: number;
  readonly state: string;
  /** The Report itself blocks, or a blocking question is open after it (fields kept since #282; absent before). */
  readonly blocked: boolean;
}

export interface UsageTicket {
  readonly ticketId: string;
  readonly slug?: string;
  readonly startedAt: number;
  /** End of the latest period, when it has ended. */
  readonly endedAt?: number;
  /** End of the first period: the Ticket's own run before any resume. */
  readonly firstEndedAt?: number;
  readonly final?: string;
  /** Periods: 1 plus each resume. */
  readonly runs: number;
  readonly reports: readonly UsageReport[];
  /** When an answer or follow-up was handed to it (Trigger delivery ledger; times kept since #282). */
  readonly deliveries: readonly number[];
  /** Hand-overs recorded before their time was kept: while any exist, the time it waited on a person is unknown. */
  readonly untimedDeliveries: number;
  /** Skill names whose SKILL.md its Executor read. */
  readonly skills: readonly string[];
}

export interface UsageAnswer {
  readonly source: string;
  readonly receivedAt: number;
  /** When the message entered Main's conversation. */
  readonly enteredAt: number;
  /** End of Main's first response after it. */
  readonly firstResponseAt?: number;
  /** End of Main's first response with text or `create_ticket`, or when its `reply` was sent (its Receipt's time). */
  readonly answeredAt?: number;
}

export interface UsageFacts {
  readonly calls: readonly UsageCall[];
  readonly tools: readonly UsageToolCall[];
  readonly tickets: readonly UsageTicket[];
  readonly answers: readonly UsageAnswer[];
  /** The root conversation: Main's, the one no Ticket owns. Readers of Main's queue tell it from an Executor's by this. */
  readonly mainConversation?: number;
}

type Json = Record<string, unknown>;
type Message = { readonly role?: string; readonly timestamp?: number; readonly durationMs?: number; readonly usage?: Json; readonly content?: unknown; readonly toolName?: string; readonly toolCallId?: string; readonly isError?: boolean; readonly provider?: string; readonly model?: string; readonly stopReason?: string; readonly responseId?: string };

const PAGE = 200;
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
// A path into a skill folder: `.../skills/<name>/SKILL.md`.
const SKILL_RE = /skills\/([A-Za-z0-9._-]+)\/SKILL\.md/g;
// A person's message, from the entry's own mark (`from`, written since #293). Entries written before it carry no mark;
// for those alone the Source's name is the guess: the Watchdog's notices came from a `watchdog` entry.
function isPerson(data: Json, source: string): boolean {
  if (data.from === "watchdog") return false;
  if (data.from === "source") return true;
  return !source.startsWith("watchdog") && source !== "webhook";
}

async function* pages<T>(read: (cursor: Cursor | undefined) => Promise<{ readonly items: readonly T[]; readonly next?: Cursor }>): AsyncGenerator<T> {
  let cursor: Cursor | undefined;
  do {
    const page = await read(cursor);
    yield* page.items;
    cursor = page.next;
  } while (cursor !== undefined);
}

function contentParts(message: Message): Json[] {
  return Array.isArray(message.content) ? (message.content as Json[]) : [];
}

function skillsIn(message: Message): string[] {
  const found: string[] = [];
  for (const part of contentParts(message)) {
    if (part.type !== "toolCall") continue;
    for (const match of JSON.stringify(part.arguments ?? {}).matchAll(SKILL_RE)) if (match[1] !== undefined) found.push(match[1]);
  }
  return found;
}

// What in this response answers the message. Text in Main's conversation answers only for a Source with no messenger
// (that is where its writer reads), at the response's end. A `create_ticket` for this very message (`triggerRef`) answers
// only once its tool result says the Ticket was made, and a `reply` into the message's own Thread only once its Receipt
// is sent, which its result names: the call ids returned here wait for those results. A reply into another Thread, a
// Ticket for another message, or a call the core refused does not answer.
function answersIn(message: Message, answer: OpenAnswer): { readonly now: boolean; readonly created: string[]; readonly replies: string[] } {
  let now = false;
  const created: string[] = [];
  const replies: string[] = [];
  for (const part of contentParts(message)) {
    const args = part.arguments as Json | undefined;
    if (part.type === "text" && answer.answerBy === "text" && typeof part.text === "string" && part.text.trim() !== "") now = true;
    if (part.type !== "toolCall") continue;
    if (part.name === "create_ticket" && args?.triggerRef === answer.ref && typeof part.id === "string") created.push(part.id);
    if (part.name === "reply" && typeof part.id === "string" && (answer.threadKey === undefined || args?.threadKey === answer.threadKey)) replies.push(part.id);
  }
  return { now, created, replies };
}

// When each sent Receipt was sent (the outbox sets updatedAt as it settles the send), by its message id.
async function readSent(storage: Storage): Promise<Map<string, number>> {
  const sent = new Map<string, number>();
  for await (const doc of pages((cursor) => storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.receipt" }, PAGE, cursor, CTX))) {
    const value = (await storage.document(doc.id, "current", CTX))?.value as Json | undefined;
    if (doc.key !== undefined && value?.status === "sent") sent.set(doc.key, num(value.updatedAt));
  }
  return sent;
}

type Periods = Map<string, Json[]>;

// Every `pivot.ticket` task, grouped by Ticket (a resume is a new task that reuses the first Executor conversation),
// the conversation the tasks belong to (Main's), and which Executor conversation works on which Ticket.
async function readTickets(storage: Storage): Promise<{ periods: Periods; mainId?: number; ticketOf: Map<number, string> }> {
  const periods: Periods = new Map();
  let mainId: number | undefined;
  for await (const task of pages((cursor) => storage.scanTasks({ kind: "pivot.ticket" }, PAGE, cursor, CTX))) {
    const record = task as unknown as Json;
    const ticketId = str((record.input as Json | undefined)?.ticketId);
    if (ticketId === undefined) continue;
    mainId ??= num(record.conversationId);
    periods.set(ticketId, [...(periods.get(ticketId) ?? []), record]);
  }
  const ticketOf = new Map<number, string>();
  for (const [ticketId, tasks] of periods) {
    for (const task of tasks) {
      for await (const conversation of pages((cursor) => storage.scanConversations({ ownerTaskId: task.id as never }, PAGE, cursor, CTX))) ticketOf.set(conversation.id as number, ticketId);
    }
  }
  return { periods, ...(mainId === undefined ? {} : { mainId }), ticketOf };
}

// When each Trigger arrived, and when each was handed to a Ticket (the delivery ledger is kept on the Trigger).
async function readTriggers(storage: Storage): Promise<{ received: Map<string, number>; deliveries: Map<string, number[]>; untimed: Map<string, number> }> {
  const received = new Map<string, number>();
  const deliveries = new Map<string, number[]>();
  const untimed = new Map<string, number>();
  for await (const doc of pages((cursor) => storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "pivot.trigger" }, PAGE, cursor, CTX))) {
    const value = (await storage.document(doc.id, "current", CTX))?.value as Json | undefined;
    const entry = str((value?.source as Json | undefined)?.entry);
    const triggerId = str(value?.triggerId);
    if (entry === undefined || triggerId === undefined) continue;
    received.set(`${entry}:${triggerId}`, num(value?.receivedAt));
    for (const delivery of (value?.delivered as Json[] | undefined) ?? []) {
      const ticketId = str(delivery.ticketId);
      if (ticketId === undefined) continue;
      if (typeof delivery.at === "number") deliveries.set(ticketId, [...(deliveries.get(ticketId) ?? []), delivery.at]);
      else untimed.set(ticketId, (untimed.get(ticketId) ?? 0) + 1);
    }
  }
  return { received, deliveries, untimed };
}

type OpenAnswer = {
  source: string;
  receivedAt: number;
  enteredAt: number;
  firstResponseAt?: number;
  answeredAt?: number;
  readonly ref: string;
  readonly threadKey?: string;
  readonly answerBy: "reply" | "text";
};

// One conversation's entries, oldest first, folded into the shared lists.
class Collector {
  readonly calls: UsageCall[] = [];
  readonly tools: UsageToolCall[] = [];
  readonly answers: OpenAnswer[] = [];
  readonly reports = new Map<string, UsageReport[]>();
  readonly skills = new Map<string, Set<string>>();
  private lastEnd: number | undefined;
  private open: OpenAnswer[] = [];

  private readonly since: number;
  private readonly received: ReadonlyMap<string, number>;
  private readonly sent: ReadonlyMap<string, number>;
  // Reply and Ticket calls whose tool result is still to come, with the answers each one would answer.
  private replies = new Map<string, OpenAnswer[]>();
  private created = new Map<string, OpenAnswer[]>();

  constructor(since: number, received: ReadonlyMap<string, number>, sent: ReadonlyMap<string, number>) {
    this.since = since;
    this.received = received;
    this.sent = sent;
  }

  start(): void {
    this.lastEnd = undefined;
    this.open = [];
    this.replies = new Map();
    this.created = new Map();
  }

  assistant(role: UsageRole, conversationId: number, ticketId: string | undefined, message: Message): void {
    const at = num(message.timestamp);
    const end = at + num(message.durationMs);
    // Whatever this response answers, it answers at its end or later, so an answer already at or before it is final. One
    // that rests on a reply sent later stays open: a later reply can be sent before it.
    this.open = this.open.filter((answer) => answer.answeredAt === undefined || answer.answeredAt > end);
    for (const answer of this.open) {
      answer.firstResponseAt ??= end;
      const { now, created, replies } = answersIn(message, answer);
      if (now) answer.answeredAt = Math.min(answer.answeredAt ?? end, end);
      for (const callId of created) this.created.set(callId, [...(this.created.get(callId) ?? []), answer]);
      for (const callId of replies) this.replies.set(callId, [...(this.replies.get(callId) ?? []), answer]);
    }
    if (at >= this.since) this.calls.push(callOf(role, conversationId, ticketId, message, this.lastEnd));
    this.lastEnd = end;
    if (ticketId === undefined) return;
    const set = this.skills.get(ticketId) ?? new Set<string>();
    for (const name of skillsIn(message)) set.add(name);
    this.skills.set(ticketId, set);
  }

  tool(role: UsageRole, ticketId: string | undefined, message: Message): void {
    this.resulted(message);
    const at = num(message.timestamp);
    if (at < this.since) return;
    this.tools.push({ role, ...(ticketId === undefined ? {} : { ticketId }), tool: message.toolName ?? "?", at, ...(typeof message.durationMs === "number" ? { durationMs: message.durationMs } : {}), isError: message.isError === true });
  }

  // A tool call's result tells what the call did: the Ticket it made (`create_ticket` names it, tools.ts) answers the
  // message, and the `reply` tool's result names its Receipt (`message <id> is <status>`). A failed call names nothing,
  // so it answers nothing — Main's attempt is not the person's answer.
  private resulted(message: Message): void {
    if (message.toolCallId === undefined || message.isError === true) return;
    const at = num(message.timestamp) + num(message.durationMs);
    for (const answer of this.created.get(message.toolCallId) ?? []) answer.answeredAt = Math.min(answer.answeredAt ?? at, at);
    const waiting = this.replies.get(message.toolCallId);
    if (waiting === undefined) return;
    const part = contentParts(message).find((item) => item.type === "text");
    const messageId = /^message (\S+) is /.exec(typeof part?.text === "string" ? part.text : "")?.[1];
    const sentAt = messageId === undefined ? undefined : this.sent.get(messageId);
    if (sentAt === undefined) return;
    for (const answer of waiting) answer.answeredAt = Math.min(answer.answeredAt ?? sentAt, sentAt);
  }

  report(data: Json, at: number): void {
    const ticketId = str(data.ticketId);
    if (ticketId === undefined) return;
    const open = Array.isArray(data.open) ? (data.open as Json[]) : [];
    const blocked = data.state === "blocked" || data.blocking === true || open.some((item) => item.blocking === true);
    this.reports.set(ticketId, [...(this.reports.get(ticketId) ?? []), { at: typeof data.at === "number" ? data.at : at, state: str(data.state) ?? "?", blocked }]);
  }

  trigger(data: Json, at: number): void {
    const ref = str(data.triggerRef) ?? "";
    const source = ref.split(":")[0] ?? "";
    if (!isPerson(data, source) || at < this.since) return;
    // A ref written before the source-identity migration is `<source>:<instance>:<id>`; the document is keyed by the id.
    const receivedAt = typeof data.receivedAt === "number" ? data.receivedAt : (this.received.get(ref) ?? this.received.get(`${source}:${ref.split(":").at(-1)}`) ?? at);
    const threadKey = str(data.threadKey);
    // Written since #293; before it, a message owed a reply (`replyOwed`) came from a Source with a messenger.
    const answerBy = data.answerBy === "text" || data.answerBy === "reply" ? data.answerBy : data.replyOwed === true ? "reply" : "text";
    const answer: OpenAnswer = { source, receivedAt, enteredAt: at, ref, answerBy, ...(threadKey === undefined ? {} : { threadKey }) };
    this.open.push(answer);
    this.answers.push(answer);
  }
}

function callOf(role: UsageRole, conversationId: number, ticketId: string | undefined, message: Message, lastEnd: number | undefined): UsageCall {
  const at = num(message.timestamp);
  const usage = message.usage ?? {};
  return {
    role,
    conversationId,
    ...(ticketId === undefined ? {} : { ticketId }),
    model: `${message.provider ?? "?"}/${message.model ?? "?"}`,
    at,
    durationMs: num(message.durationMs),
    input: num(usage.input),
    output: num(usage.output),
    cacheRead: num(usage.cacheRead),
    cacheWrite: num(usage.cacheWrite),
    cost: num((usage.cost as Json | undefined)?.total),
    stop: message.stopReason ?? "?",
    ...(message.responseId === undefined ? {} : { responseId: message.responseId }),
    ...(lastEnd === undefined ? {} : { idleGapMs: Math.max(0, at - lastEnd) }),
  };
}

function ticketOf(ticketId: string, tasks: readonly Json[], collected: Collector, triggers: { readonly deliveries: ReadonlyMap<string, number[]>; readonly untimed: ReadonlyMap<string, number> }): UsageTicket | undefined {
  const sorted = [...tasks].sort((a, b) => num(a.startedAt) - num(b.startedAt));
  const first = sorted[0];
  const last = sorted.at(-1);
  if (first === undefined || last === undefined) return undefined;
  const result = ((last.state as Json | undefined)?.outcome as Json | undefined)?.result as Json | undefined;
  const slug = str((first.input as Json).slug);
  // A period with no Report result ended otherwise: a stop or a fault, named by its outcome's status.
  const outcome = (last.state as Json | undefined)?.outcome as Json | undefined;
  const final = str(result?.state) ?? (last.endedAt === undefined ? undefined : (str(outcome?.status) ?? "ended"));
  return {
    ticketId,
    ...(slug === undefined ? {} : { slug }),
    startedAt: num(first.startedAt),
    ...(last.endedAt === undefined ? {} : { endedAt: num(last.endedAt) }),
    ...(first.endedAt === undefined ? {} : { firstEndedAt: num(first.endedAt) }),
    ...(final === undefined ? {} : { final }),
    runs: sorted.length,
    reports: [...(collected.reports.get(ticketId) ?? [])].sort((a, b) => a.at - b.at),
    deliveries: [...(triggers.deliveries.get(ticketId) ?? [])].sort((a, b) => a - b),
    untimedDeliveries: triggers.untimed.get(ticketId) ?? 0,
    skills: [...(collected.skills.get(ticketId) ?? [])].sort(),
  };
}

/** Reads every fact `usage` reports from a Pivot's storage. `since` (ms) drops calls, Tickets and answers before it. */
export async function readUsage(storage: Storage, options: { readonly since?: number } = {}): Promise<UsageFacts> {
  const since = options.since ?? 0;
  const read = await readTickets(storage);
  const { periods, ticketOf: ticketOfConversation } = read;
  // Main's conversation is the root: owned by no task and no conversation, which Pivot has with no Ticket yet too.
  let mainId = read.mainId;
  for await (const conversation of pages((cursor) => storage.scanConversations({}, PAGE, cursor, CTX))) {
    if (conversation.owner === undefined && conversation.parent === undefined) {
      mainId ??= conversation.id as number;
      break;
    }
  }
  const triggers = await readTriggers(storage);
  const { received } = triggers;
  const collected = new Collector(since, received, await readSent(storage));
  for await (const conversation of pages((cursor) => storage.scanConversations({}, PAGE, cursor, CTX))) {
    const conversationId = conversation.id as number;
    const ticketId = ticketOfConversation.get(conversationId);
    const role: UsageRole | undefined = conversationId === mainId ? "main" : ticketId !== undefined ? "executor" : undefined;
    if (role === undefined) continue;
    collected.start();
    for await (const entry of pages((cursor) => storage.scanEntries({ conversationId: conversation.id, order: "ascending" }, PAGE, cursor, CTX))) {
      const message = (entry.model?.[0] ?? {}) as Message;
      const data = (entry.data ?? {}) as Json;
      if (entry.kind === "pi.assistant") collected.assistant(role, conversationId, ticketId, message);
      else if (entry.kind === "pi.tool-result") collected.tool(role, ticketId, message);
      else if ((entry.kind === "pivot.report" || entry.kind === "pivot.status") && role === "main") collected.report(data, num(message.timestamp));
      else if (entry.kind === "pivot.trigger" && role === "main") collected.trigger(data, num(message.timestamp));
    }
  }
  const tickets = [...periods].flatMap(([ticketId, tasks]) => {
    const ticket = ticketOf(ticketId, tasks, collected, triggers);
    // A Ticket belongs to the window when any of its periods started or ended in it (a resume today of an old Ticket).
    const active = tasks.some((task) => num(task.startedAt) >= since || (task.endedAt !== undefined && num(task.endedAt) >= since));
    return ticket === undefined || !active ? [] : [ticket];
  });
  return {
    calls: collected.calls,
    tools: collected.tools,
    tickets: tickets.sort((a, b) => a.startedAt - b.startedAt),
    answers: collected.answers,
    ...(mainId === undefined ? {} : { mainConversation: mainId }),
  };
}
