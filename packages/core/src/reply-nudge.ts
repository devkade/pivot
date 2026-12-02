import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import {
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  LiveDoc,
  InboxDoc,
  type EntryId,
  type EntryRecord,
  type HookApi,
  type HookRegistration,
  type YieldDecision,
} from "@earendil-works/pi-durable";
import { ThreadDoc, TicketThreadsDoc } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";
import { replyNudgeText } from "./messages.ts";
import { REPLY_NUDGE_ENTRY, replyRoute, ticketReplyOf, triggerRefIn } from "./reply-threads.ts";
import type { Runtime } from "./runtime-context.ts";

// The reply nudge: a Main run that was asked to answer in a messenger thread, ended with text, and never called `reply`
// is sent back to work, in the same run, with a message telling it the text reached no one. Main then answers with
// `reply` itself: the core still never posts on Main's behalf (8caa427), it only points out the answer that was lost.
//
// Measured on the prod instance (deepseek-v4.1-flash, 2026-11-17..30, issue #109): of 37 runs whose card asked for a
// reply in a thread, 13 ended in text with no `reply` and the person got nothing; the only recovery was the person asking
// "why no answer?". The wording rule (main.md, the card's `reply-channel` line, reply.md) did not hold, and nothing saw
// the loss: no Receipt is created, so health and status stay clean.
//
// One nudge per lost answer: if the run also ends in text without `reply` after the nudge, the loss is reported as an
// `answer-not-sent` event and nothing more is asked, so a model that never calls `reply` costs one extra request, not a
// loop. A `progress` or `idle` Report is not nudged: a heartbeat is not an answer, and nudging every one would double the
// requests of a working Ticket. An empty final text is a choice to stay silent and is left alone.
//
// It is an `onYield` task (pi-durable 1.6.0, #138): the answer is committed before the task runs, and the run's inputs
// stay open meanwhile, so whoever waits on the person's message sees it answered only once `reply` happened. The task's
// `continue` is the nudge. The task's terminal commit writes the nudge's `pivot.reply-nudge` entry (no model message: the
// continuation carries the text) together with its decision, so a crash before it asks again and a crash after it never
// asks twice. That entry starts a new part of the run, read as a nudge's own run used to be read: what was owed before it
// is what the nudge asked for, and `reply` answers only its destinations (cardThreadsOf).
//
// A user message or a reset queued before the run continues wins over the continuation, and the run ends with its
// answer. Main is often answering while Reports and messages queue, so such a nudge is not dropped: the run the queued
// message starts owes what it asked for (carriedInto) and is nudged at its end, as the queued nudge used to run after it.

const PAGE = 100;
const QUIET_REPORT_STATES: ReadonlySet<string> = new Set(["progress", "idle"]);

type ReplyObligation = { thread: string; alternatives: string[] };

function answered({ alternatives }: ReplyObligation, replied: ReadonlySet<string>): boolean {
  return alternatives.some((key) => replied.has(key));
}

function exactReply(thread: string): ReplyObligation {
  return { thread, alternatives: [thread] };
}

function textOf(message: Message): string {
  const content = message.content as string | readonly { type: string; text?: string }[];
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

function triggerAskedIn(text: string, thread: string, body: unknown): boolean {
  const suffix = `\n\n${typeof body === "string" ? body : ""}`;
  const end = typeof body === "string" && text.endsWith(suffix) ? text.length - suffix.length : text.indexOf("\n\n");
  const header = end === -1 ? text : text.slice(0, end);
  const route = ` in thread ${thread}\naddressed to Pivot: `;
  const start = header.lastIndexOf(route);
  return start !== -1 && header.startsWith(`yes\nanswer: in thread ${thread} (`, start + route.length);
}

function queuedObligations(data: { threadKeys?: string[]; obligations?: ReplyObligation[] } | undefined): ReplyObligation[] {
  const obligations = data?.obligations ?? [];
  const represented = new Set(obligations.map(({ thread }) => thread));
  // Older nudges listed every thread but serialized alternatives only for Reports.
  return [...obligations, ...(data?.threadKeys ?? []).filter((thread) => !represented.has(thread)).map(exactReply)];
}

function reportAskedIn(text: string, thread: string): boolean {
  const header = /^\[report ticket \S+\] state: (\w+)(?: \([^\n]*\))?; reply in thread /.exec(text);
  const state = header?.[1];
  return header !== null && state !== undefined && !QUIET_REPORT_STATES.has(state) && text.startsWith(`${thread}\n`, header[0].length);
}

// What one part of a run was asked, what it answered with `reply`, and what the nudge that started it asked for.
// `carried` is what a nudge before the run asked for when its continuation was not taken (carriedInto).
type Part = {
  reports: ReplyObligation[];
  triggers: Map<string, { thread: string; asked: boolean }>;
  created: Set<string>;
  openingOwed: Set<string>;
  carried: ReplyObligation[];
  nudged: ReplyObligation[];
  replied: Set<string>;
  restrictReply: boolean;
};

function startPart(carried: ReplyObligation[], nudged: ReplyObligation[]): Part {
  return { reports: [], triggers: new Map(), created: new Set(), openingOwed: new Set(), carried, nudged, replied: new Set(), restrictReply: false };
}

function readEntry(part: Part, entry: EntryRecord, threads: readonly string[]): void {
  const ref = triggerRefIn(entry);
  const ticket = ticketReplyOf(entry);
  if (ticket !== undefined) {
    part.created.add(ticket.triggerRef);
    part.openingOwed.add(ticket.startThread);
  }
  for (const message of entry.model ?? []) {
    if (message.role === "user") {
      const thread = threads[0];
      const data = entry.data as { replyOwed?: unknown; text?: unknown } | undefined;
      if (ref !== undefined && thread !== undefined) part.triggers.set(ref, { thread, asked: typeof data?.replyOwed === "boolean" ? data.replyOwed : triggerAskedIn(textOf(message), thread, data?.text) });
      if (entry.kind === "pivot.report" && thread !== undefined && reportAskedIn(textOf(message), thread)) part.reports.push({ thread, alternatives: [...threads] });
    }
    if (message.role !== "assistant") continue;
    for (const content of message.content) {
      if (content.type !== "toolCall" || content.name !== "reply") continue;
      const thread = (content.arguments as { threadKey?: unknown } | undefined)?.threadKey;
      if (typeof thread === "string") {
        part.replied.add(thread);
        part.openingOwed.delete(thread);
      }
    }
  }
}

type RunReader = Pick<HookApi, "conversationId" | "snapshot" | "entries" | "entry">;

// A nudge whose continuation a queued user message or reset won over (pi-durable takes it only when neither is queued)
// lies between the last answer before this run and the run's first entry: what it asked for is owed by this run.
async function carriedInto(reader: RunReader, first: EntryId, context: Context): Promise<ReplyObligation[]> {
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await reader.entries({ maxEntryId: first, order: "descending" }, PAGE, cursor, context);
    for (const entry of page.items) {
      if (entry.id === first) continue;
      // A nudge the model read (an older one, queued as an input with its text) is not one whose text was lost.
      if (entry.kind === REPLY_NUDGE_ENTRY && entry.model === undefined) return queuedObligations(entry.data as Parameters<typeof queuedObligations>[0]);
      if ((entry.model ?? []).some((message) => message.role === "assistant")) return [];
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return [];
}

// The run from `first` to its answer, read from its last nudge on: a nudge starts a part of its own.
async function readRun(reader: RunReader, first: EntryId, answer: EntryId, context: Context) {
  let part = startPart(await carriedInto(reader, first, context), []);
  const records = {
    ticketThreads: (ticketId: string) => reader.snapshot(TicketThreadsDoc, ticketId, context),
    thread: (thread: string) => reader.snapshot(ThreadDoc, threadDocKeyOf(thread), context),
  };
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await reader.entries({ minEntryId: first, maxEntryId: answer, order: "ascending" }, PAGE, cursor, context);
    for (const entry of page.items) {
      // What a task's nudge asked for includes what this run carried; an older nudge, queued as the run's input, does not.
      if (entry.kind === REPLY_NUDGE_ENTRY) part = startPart(entry.model === undefined ? [] : part.carried, queuedObligations(entry.data as Parameters<typeof queuedObligations>[0]));
      const route = await replyRoute(entry, records);
      part.restrictReply ||= route.restricted;
      readEntry(part, entry, route.threads);
    }
    cursor = page.next;
  } while (cursor !== undefined);
  // A creation takes only its own Trigger's answer, even if another Trigger used the same channel.
  const owed = [...part.openingOwed].map(exactReply);
  for (const [ref, { thread, asked }] of part.triggers) if (asked && !part.created.has(ref) && !part.replied.has(thread)) owed.push(exactReply(thread));
  for (const report of part.reports) if (!answered(report, part.replied)) owed.push(report);
  const carried = part.carried.filter((item) => !answered(item, part.replied));
  return { owed, carried, nudged: part.nudged, replied: part.replied, restrictReply: part.restrictReply };
}

type Decision = { lost: string[]; threadKeys: string[]; entry?: { kind: string; data: { threadKeys: string[]; restrictReply: boolean; replyThreads: string[]; obligations: ReplyObligation[] } } };

async function decide(reader: RunReader, context: Context): Promise<Decision> {
  const run = (await reader.snapshot(LiveDoc, reader.conversationId, context))?.run;
  const answer = run?.yield?.answer;
  if (answer === undefined) return { lost: [], threadKeys: [] };
  const message = (await reader.entry(answer, context))?.model?.find(({ role }) => role === "assistant");
  const { owed, carried, nudged, replied, restrictReply } = await readRun(reader, run?.first ?? answer, answer, context);
  // An empty final text is a choice to stay silent about this run's asks, not about an earlier run's lost answer.
  const silent = message === undefined || textOf(message).trim() === "";
  // Newly owed answers come from the inputs and openings after the last nudge, not from that nudge.
  const lost = silent ? [] : [...new Set(nudged.filter((item) => !answered(item, replied)).map(({ thread }) => thread))];
  const obligations = silent ? carried : [...carried, ...owed];
  const threadKeys = [...new Set(obligations.map(({ thread }) => thread))];
  if (threadKeys.length === 0) return { lost, threadKeys };
  const replyThreads = [...new Set(obligations.flatMap(({ alternatives }) => alternatives))];
  return { lost, threadKeys, entry: { kind: REPLY_NUDGE_ENTRY, data: { threadKeys, restrictReply, replyThreads, obligations } } };
}

export function createReplyNudgeTask(runtimeOf: () => Runtime) {
  return defineTask<null, { phase: "decide" }, YieldDecision>({
    name: "pivot.reply-nudge",
    version: 1,
    initial: () => ({ phase: "decide" }),
    phases: {
      decide: async (_task, runtime, context) => {
        const rt = runtimeOf();
        let decision: Decision = { lost: [], threadKeys: [] };
        try {
          decision = await decide(runtime, context);
        } catch (error) {
          rt.reportExtension(error);
        }
        const { lost, threadKeys, entry } = decision;
        await rt.failpoint("nudge.before-commit");
        let continued = false;
        await runtime.commit(async (tx) => {
          // pi-durable continues the run only when no user item and no reset is queued (generation.js takesContinuation).
          // With one queued now, the nudge is not continued here but left to the run that item starts (carriedInto).
          const { items } = await tx.doc(InboxDoc, runtime.conversationId);
          continued = entry !== undefined && !items.some((item) => item.mode !== "write" || item.entry.head === "self");
          if (entry !== undefined) await tx.appendEntry(runtime.conversationId, entry);
          const result: YieldDecision = continued ? { continue: replyNudgeText(threadKeys) } : {};
          return { status: "terminal", outcome: { status: "completed", result } };
        }, context);
        await rt.failpoint("nudge.after-commit");
        if (lost.length > 0) rt.emit({ kind: "answer-not-sent", threadKeys: lost });
        if (continued) rt.emit({ kind: "reply-nudged", threadKeys });
      },
    },
    abort: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}

export type ReplyNudgeTask = ReturnType<typeof createReplyNudgeTask>;

// Every final answer of Main asks for the task, also an empty one: the run may owe an earlier run's lost answer
// (carriedInto), and deciding that reads the transcript, which must not hold the answer's commit back.
export function createReplyNudgeHook(task: ReplyNudgeTask): HookRegistration {
  return hook(GenerationTask, { onYield: () => ({ kind: "tasks", tasks: [hookTask(task, null)] }) });
}
