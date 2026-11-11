import type { Context } from "@earendil-works/chord";
import type { Message } from "@earendil-works/pi-ai";
import { GenerationTask, hook, type EntryRecord, type HookApi, type HookRegistration, type RunSummary } from "@earendil-works/pi-durable";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { replyNudgeText } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";

// The reply guard: a person whose message Main must answer gets an answer, whatever the model. Measured on pivot-dev
// (packages/e2e/eval/reply-channel/repro.ts): flash-class models end a run with the answer as plain text and never call
// reply, and no wording held for every case. After a Main run that ended in text, if a person's message in it asked for a
// reply in a messenger thread and nothing in the run answered, the guard queues one nudge naming the trigger and thread.
// If the run that nudge starts ends in text again, the guard sends that text to the thread itself, through the outbox.
// An empty answer is a choice to stay silent and is left alone.
//
// It runs after the answer is committed (`afterRun`), never before: work in `onYield` holds the answer's commit back,
// and a stop in that window makes the next process ask the model again.

export const REPLY_NUDGE_ENTRY = "pivot.reply-nudge";
// Calls that answer the person: reply posts, create_ticket makes Pivot post the start notice.
const ANSWERING_TOOLS = new Set(["reply", "create_ticket"]);
// A run is read in pages up to this many entries; a Main run is far shorter.
const RUN_MAX = 400;
const PAGE = 100;

interface Needed {
  readonly triggerRef: string;
  readonly threadKey: string;
}

function textOf(message: Message): string {
  const content = message.content as string | readonly { type: string; text?: string }[];
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

// The cards of one relay entry (a fault release joins several), newest last; only an addressed person's message with a
// messenger thread asks for a reply. Watchdog and console cards say "answer in plain text" and never match.
function neededOf(text: string): Needed | undefined {
  let found: Needed | undefined;
  for (const card of text.split("\n\n---\n\n")) {
    const head = /^\[trigger (\S+)\]/.exec(card);
    const answer = /^answer: reply in thread (\S+)/m.exec(card);
    if (head && answer && /^addressed to Pivot: yes$/m.test(card)) found = { triggerRef: head[1]!, threadKey: answer[1]! };
  }
  return found;
}

function nudgeOf(entry: EntryRecord): Needed | undefined {
  const data = entry.data as { triggerRef?: unknown; threadKey?: unknown } | undefined;
  return typeof data?.triggerRef === "string" && typeof data.threadKey === "string" ? { triggerRef: data.triggerRef, threadKey: data.threadKey } : undefined;
}

async function runEntries(api: HookApi, run: RunSummary, context: Context): Promise<EntryRecord[]> {
  const entries: EntryRecord[] = [];
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries({ minEntryId: run.first, maxEntryId: run.last, order: "ascending" }, PAGE, cursor, context);
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined && entries.length < RUN_MAX);
  return entries;
}

export function createReplyGuardHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(GenerationTask, {
    async afterRun(run: RunSummary, api: HookApi, context: Context) {
      if (run.reason !== "answer") return undefined;
      const rt = runtimeOf();
      try {
        const entries = await runEntries(api, run, context);
        const answer = entries.find((entry) => entry.id === run.answer)?.model?.find((message) => message.role === "assistant");
        const text = answer === undefined ? "" : textOf(answer).trim();
        if (text === "") return undefined;
        let needed: Needed | undefined;
        let nudged: Needed | undefined;
        for (const entry of entries) {
          if (entry.kind === REPLY_NUDGE_ENTRY) nudged = nudgeOf(entry) ?? nudged;
          for (const message of entry.model ?? []) {
            if (message.role === "assistant" && message.content.some((part) => part.type === "toolCall" && ANSWERING_TOOLS.has(part.name))) return undefined;
            if (entry.kind === "pivot.trigger" && message.role === "user") needed = neededOf(textOf(message)) ?? needed;
          }
        }
        // The nudge did not take: send the answer as written. The key is the trigger's, so a hook that runs again after a
        // crash posts nothing twice.
        if (nudged !== undefined) {
          const { triggerRef, threadKey } = nudged;
          await rt.telemetry.startSpan({ name: "pivot.reply-guard.send", attributes: { triggerRef } }, () =>
            rt.api.reply({ threadKey: makeThreadKey(threadKey), text, idempotencyKey: `reply-guard:${triggerRef}` }),
          );
        }
        if (needed !== undefined && needed.triggerRef !== nudged?.triggerRef) {
          const { triggerRef, threadKey } = needed;
          await rt.telemetry.startSpan({ name: "pivot.reply-guard.nudge", attributes: { triggerRef } }, () =>
            rt.root.submit(
              {
                type: "input",
                content: replyNudgeText(triggerRef, threadKey),
                requestId: `reply-nudge:${triggerRef}`,
                whenBusy: "followUp",
                entry: { kind: REPLY_NUDGE_ENTRY, data: { triggerRef, threadKey } },
              },
              CTX,
            ),
          );
        }
      } catch (error) {
        rt.reportExtension(error);
      }
      return undefined;
    },
  });
}
