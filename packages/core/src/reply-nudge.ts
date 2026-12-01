import type { Context } from "@earendil-works/chord";
import type { Message } from "@earendil-works/pi-ai";
import { GenerationTask, hook, type EntryRecord, type HookApi, type HookRegistration, type RunSummary } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { replyNudgeText } from "./messages.ts";
import { REPLY_NUDGE_ENTRY, replyRoute } from "./reply-threads.ts";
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

function textOf(message: Message): string {
  const content = message.content as string | readonly { type: string; text?: string }[];
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

// The threads one card entry asks Main to answer in. A trigger relay may join several cards; only an addressed person's
// message whose source has a messenger asks (a plain-text card says "answer in plain text" and never matches).
export function threadsAskedIn(entry: EntryRecord, text: string): string[] {
  const found: string[] = [];
  if (entry.kind === "pivot.trigger") {
    for (const card of text.split("\n\n---\n\n")) {
      const thread = /^answer: in thread (\S+) \(/m.exec(card)?.[1];
      if (thread !== undefined && /^addressed to Pivot: yes$/m.test(card)) found.push(thread);
    }
  }
  if (entry.kind === "pivot.report") {
    const [, state, thread] = /^\[report ticket \S+\] state: (\w+)[^\n]*; reply in thread (\S+)$/m.exec(text) ?? [];
    if (state !== undefined && thread !== undefined && !QUIET_REPORT_STATES.has(state)) found.push(thread);
  }
  return found;
}

// What one run was asked, what it answered with `reply`, and what an earlier nudge in it already asked for.
async function readRun(api: HookApi, run: RunSummary, context: Context) {
  const asked = new Set<string>();
  const obligations: { thread: string; alternatives: string[] }[] = [];
  const authorized = new Set<string>();
  const nudged = new Map<string, readonly string[]>();
  const replied = new Set<string>();
  let restrictReply = false;
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ minEntryId: run.first, maxEntryId: run.last, order: "ascending" }, PAGE, cursor, context);
    for (const entry of page.items) {
      const route = replyRoute(entry);
      restrictReply ||= route.restricted;
      for (const thread of route.threads) authorized.add(thread);
      if (entry.kind === REPLY_NUDGE_ENTRY) {
        const data = entry.data as { threadKeys?: string[]; obligations?: { thread: string; alternatives: string[] }[] } | undefined;
        for (const thread of data?.threadKeys ?? []) nudged.set(thread, [thread]);
        for (const { thread, alternatives } of data?.obligations ?? []) nudged.set(thread, alternatives);
      }
      for (const message of entry.model ?? []) {
        if (message.role === "user") for (const thread of threadsAskedIn(entry, textOf(message))) {
          if (entry.kind === "pivot.report") obligations.push({ thread, alternatives: route.threads });
          else asked.add(thread);
        }
        if (message.role !== "assistant") continue;
        for (const part of message.content) {
          if (part.type !== "toolCall" || part.name !== "reply") continue;
          const thread = (part.arguments as { threadKey?: unknown } | undefined)?.threadKey;
          if (typeof thread === "string") replied.add(thread);
        }
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  for (const { thread, alternatives } of obligations) if (!alternatives.some((key) => replied.has(key))) asked.add(thread);
  return { asked, nudged, replied, restrictReply, authorized, obligations };
}

async function settleRun(rt: Runtime, api: HookApi, run: RunSummary, context: Context): Promise<void> {
  const answer = (await api.entry(run.answer, context))?.model?.find((message) => message.role === "assistant");
  if (answer === undefined || textOf(answer).trim() === "") return;
  const { asked, nudged, replied, restrictReply, authorized, obligations } = await readRun(api, run, context);
  // Already nudged once and still no `reply`: say so where an operator looks, and ask nothing more.
  const lost = [...nudged].filter(([, alternatives]) => !alternatives.some((key) => replied.has(key))).map(([thread]) => thread);
  if (lost.length > 0) rt.emit({ kind: "answer-not-sent", threadKeys: lost });
  const owed = [...asked].filter((thread) => !replied.has(thread) && !nudged.has(thread));
  if (owed.length === 0) return;
  rt.emit({ kind: "reply-nudged", threadKeys: owed });
  await rt.root.submit(
    {
      type: "input",
      content: replyNudgeText(owed),
      requestId: `reply-nudge:${run.answer}`,
      whenBusy: "followUp",
      entry: { kind: REPLY_NUDGE_ENTRY, data: { threadKeys: owed, restrictReply, replyThreads: [...authorized], obligations: obligations.filter(({ thread }) => owed.includes(thread)) } },
    },
    CTX,
  );
}

export function createReplyNudgeHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(GenerationTask, {
    async afterRun(run: RunSummary, api: HookApi, context: Context) {
      if (run.reason !== "answer") return undefined;
      const rt = runtimeOf();
      try {
        await settleRun(rt, api, run, context);
      } catch (error) {
        rt.reportExtension(error);
      }
      return undefined;
    },
  });
}
