import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { GenerationTask, LiveDoc, hook, type HookApi, type HookRegistration, type RunSummary } from "@earendil-works/pi-durable";
import type { ReplyPolicy, ReplySummary } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { ThreadDoc, TicketThreadsDoc } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";
import { loopLeftUnanswered } from "./loop-stop.ts";
import { replyReminder } from "./messages.ts";
import { REPLY_NUDGE_ENTRY, relaysOf, type ReportRelay, replyRoute, ticketReplyOf, triggerRefIn } from "./reply-threads.ts";
import type { Runtime } from "./runtime-context.ts";

// The reply nudge: a Main run that was asked to answer in a messenger thread, ended with text, and never called `reply`
// gets one more input telling it the text reached no one. Main then answers with `reply` itself: the core still never
// posts on Main's behalf (8caa427), it only points out the answer that was lost.
//
// Measured on the prod instance (deepseek-v4.1-flash, 2026-11-17..30, issue #109): of 37 runs whose card asked for a
// reply in a thread, 13 ended in text with no `reply` and the person got nothing; the only recovery was the person asking
// "why no answer?". The wording rule (main.md, the card's `reply-channel` line, reply.md) did not hold, and nothing saw
// the loss: no Receipt is created, so health and status stay clean.
//
// One nudge per lost answer: if the run the nudge starts also ends in text without `reply`, the loss is reported as an
// `answer-not-sent` event and nothing more is asked, so a model that never calls `reply` costs one extra request, not a
// loop. A `progress` or `idle` Report is not nudged: a heartbeat is not an answer, and nudging every one would double the
// requests of a working Ticket. An empty final text is a choice to stay silent and is left alone.
//
// It runs in `afterRun`, after the answer is committed, never in `onYield`: work there holds the answer's commit back,
// and a stop in that window makes the next process ask the model again (6ad1af2). The nudge's requestId is the run's
// answer entry, so a hook that runs again after a crash queues nothing twice.

const PAGE = 100;
const QUIET_REPORT_STATES: ReadonlySet<string> = new Set(["progress", "idle"]);

type ReplyObligation = { thread: string; alternatives: string[]; relay?: ReportRelay };

function answered({ alternatives, relay }: ReplyObligation, replied: ReadonlySet<string>, sent: ReadonlySet<string>): boolean {
  return relay ? sent.has(JSON.stringify([relay.ref, relay.thread])) : alternatives.some((key) => replied.has(key));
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

// What one run was asked, what it answered with `reply`, and what an earlier nudge in it already asked for.
async function readRun(api: HookApi, run: RunSummary, context: Context) {
  const reports: ReplyObligation[] = [];
  const sent = new Set<string>();
  const triggers = new Map<string, { thread: string; asked: boolean }>();
  const created = new Set<string>();
  const openingOwed = new Set<string>();
  const nudged: ReplyObligation[] = [];
  const replied = new Set<string>();
  let restrictReply = false;
  const records = {
    ticketThreads: (ticketId: string) => api.snapshot(TicketThreadsDoc, ticketId, context),
    thread: (thread: string) => api.snapshot(ThreadDoc, threadDocKeyOf(thread), context),
  };
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ minEntryId: run.first, maxEntryId: run.last, order: "ascending" }, PAGE, cursor, context);
    for (const entry of page.items) {
      const route = await replyRoute(entry, records);
      restrictReply ||= route.restricted;
      const ref = triggerRefIn(entry);
      const ticket = ticketReplyOf(entry);
      if (ticket !== undefined) {
        created.add(ticket.triggerRef);
        openingOwed.add(ticket.startThread);
      }
      if (entry.kind === REPLY_NUDGE_ENTRY) nudged.push(...queuedObligations(entry.data as Parameters<typeof queuedObligations>[0]));
      for (const message of entry.model ?? []) {
        if (message.role === "user") {
          const thread = route.threads[0];
          const data = entry.data as { replyOwed?: unknown; text?: unknown } | undefined;
          if (ref !== undefined && thread !== undefined) triggers.set(ref, { thread, asked: typeof data?.replyOwed === "boolean" ? data.replyOwed : triggerAskedIn(textOf(message), thread, data?.text) });
          const relay = entry.kind === "pivot.report" ? relaysOf(entry)[0] : undefined;
          if (relay) reports.push({ thread: relay.thread, alternatives: [relay.thread], relay });
          else if (entry.kind === "pivot.report" && thread !== undefined && reportAskedIn(textOf(message), thread)) reports.push({ thread, alternatives: route.threads });
        }
        if (message.role !== "assistant") continue;
        for (const part of message.content) {
          if (part.type !== "toolCall" || part.name !== "reply") continue;
          const thread = (part.arguments as { threadKey?: unknown } | undefined)?.threadKey;
          if (typeof thread === "string") {
            const reportRef = (part.arguments as { reportRef?: unknown }).reportRef;
            if (typeof reportRef === "string") sent.add(JSON.stringify([reportRef, thread]));
            replied.add(thread);
            openingOwed.delete(thread);
          }
        }
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  // A creation takes only its own Trigger's answer, even if another Trigger used the same channel.
  const owed = [...openingOwed].map(exactReply);
  for (const [ref, { thread, asked }] of triggers) if (asked && !created.has(ref) && !replied.has(thread)) owed.push(exactReply(thread));
  for (const report of reports) if (!answered(report, replied, sent)) owed.push(report);
  return { owed, nudged, replied, sent, restrictReply };
}

function reminder(rt: Runtime, policy: ReplyPolicy | undefined, ending: ReplySummary["ending"], threads: readonly string[]): string | undefined {
  if (!policy) return replyReminder(undefined, threads);
  try {
    const text = policy(Object.freeze({ ending, unanswered: threads.length }));
    if (text === undefined) return undefined;
    if (typeof text === "string" && text.length <= 512 && text.trim() && !/[\r\n]/.test(text)) return replyReminder(text, threads);
    throw new Error("Invalid reply policy suggestion");
  } catch (error) {
    rt.reportExtension(error);
    return replyReminder(undefined, threads);
  }
}

async function settleRun(rt: Runtime, api: HookApi, run: RunSummary, context: Context, policy: ReplyPolicy | undefined, enabled: boolean): Promise<void> {
  const answer = run.reason === "answer" ? (await api.entry(run.answer, context))?.model?.find((message) => message.role === "assistant") : undefined;
  if (run.reason === "answer" && !answer) return;
  const loop = !answer || textOf(answer).trim() === "";
  if (loop && !(await loopLeftUnanswered(api, run, context))) return;
  if (!loop && !enabled) return;
  const { owed: obligations, nudged, replied, sent, restrictReply } = await readRun(api, run, context);
  // Newly owed answers come from this run's inputs and openings, not from the earlier nudge.
  const lost = [...new Set(nudged.filter((item) => !answered(item, replied, sent)).map(({ thread }) => thread))];
  if (lost.length > 0) rt.emit({ kind: "answer-not-sent", threadKeys: lost });
  const threadKeys = [...new Set(obligations.map(({ thread }) => thread))];
  const content = reminder(rt, policy, loop ? "loop" : "text", threadKeys);
  if (threadKeys.length === 0 || content === undefined) return;
  rt.emit({ kind: "reply-nudged", threadKeys });
  await rt.root.submit(
    {
      type: "input",
      content: [content, ...obligations.flatMap(o => o.relay ? [`reportRef=${o.relay.ref} threadKey=${o.thread}`] : [])].join("\n"),
      requestId: `${loop ? "loop-stopped" : "reply-nudge"}:${run.answer}`,
      whenBusy: "followUp",
      onAbort: "keep",
      entry: { kind: REPLY_NUDGE_ENTRY, data: { threadKeys, restrictReply, replyThreads: [...new Set(obligations.flatMap(({ alternatives }) => alternatives))], obligations } },
    },
    CTX,
  );
}

// Durable hands a run to a new generation task between tool rounds. Its first entry stays fixed.
// Main has one active run, so even an abort without afterRun retains at most one callback.
/** Pin the policy per Main run and settle either kind of reminder after the answer commits. */
export function createReplyNudgeHook(runtimeOf: () => Runtime, enabled = true): HookRegistration {
  let pin: { first: RunSummary["first"]; policy: ReplyPolicy | undefined } | undefined;
  return hook(GenerationTask, {
    async beforeRequest(_request, api, context) {
      const first = (await api.snapshot(LiveDoc, api.conversationId, context))?.run?.first;
      if (first !== undefined && first !== pin?.first) pin = { first, policy: runtimeOf().replyPolicy };
      return undefined;
    },
    async afterRun(run: RunSummary, api: HookApi, context: Context) {
      const rt = runtimeOf();
      const policy = pin?.first === run.first ? pin.policy : rt.replyPolicy;
      pin = undefined;
      try {
        await settleRun(rt, api, run, context, policy, enabled);
      } catch (error) {
        rt.reportExtension(error);
      }
      return undefined;
    },
  });
}
