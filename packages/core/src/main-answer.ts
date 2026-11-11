import type { Context } from "@earendil-works/chord";
import type { Message } from "@earendil-works/pi-ai";
import { GenerationTask, hook, type EntryRecord, type HookApi, type HookRegistration, type RunSummary } from "@earendil-works/pi-durable";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { Runtime } from "./runtime-context.ts";

// A Main run's last word is the answer. Every addressed message from a messenger that the run handled and did not
// answer with a tool gets the run's final text, in its own thread, once. This replaced the reply guard (6ad1af2),
// which nudged the model to call `reply` and sent the text itself only when the nudge failed: the requirement is that
// a person gets an answer, and making the model call a tool for it was the means that kept failing on flash-class
// models (packages/e2e/eval/reply-channel). `reply` stays for answering in another thread, or before the run ends.
//
// An empty final text is a choice to stay silent. An unaddressed message, a report relay and a source without a
// messenger (the operator's console) are not answered this way: their text stays in Main's conversation, as before.
//
// It runs after the answer is committed (`afterRun`), never before: work in `onYield` holds the answer's commit back,
// and a stop in that window makes the next process ask the model again. The idempotency key is the trigger's, so a
// replay or a Recovery that runs this hook again posts nothing twice.

// Tools that answer the person themselves: `reply` posts, `create_ticket` makes Pivot post the start notice.
const ANSWERED_BY_TOOL = new Set(["reply", "create_ticket"]);
// A run is read in pages up to this many entries; a Main run is far shorter.
const RUN_MAX = 400;
const PAGE = 100;

interface Addressed {
  readonly triggerRef: string;
  readonly threadKey: string;
}

function textOf(message: Message): string {
  const content = message.content as string | readonly { type: string; text?: string }[];
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

// The cards of one relay entry (a fault release joins several), oldest first. Only an addressed person's message with
// a messenger thread asks for an answer: a Watchdog or console card says "answer in plain text" and never matches.
function addressedIn(text: string): Addressed[] {
  const found: Addressed[] = [];
  for (const card of text.split("\n\n---\n\n")) {
    const head = /^\[trigger (\S+)\]/.exec(card);
    const answer = /^answer: in thread (\S+)/m.exec(card);
    if (head && answer && /^addressed to Pivot: yes$/m.test(card)) found.push({ triggerRef: head[1]!, threadKey: answer[1]! });
  }
  return found;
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

export function createMainAnswerHook(runtimeOf: () => Runtime): HookRegistration {
  return hook(GenerationTask, {
    async afterRun(run: RunSummary, api: HookApi, context: Context) {
      if (run.reason !== "answer") return undefined;
      const rt = runtimeOf();
      try {
        const entries = await runEntries(api, run, context);
        const answer = entries.find((entry) => entry.id === run.answer)?.model?.find((message) => message.role === "assistant");
        const text = answer === undefined ? "" : textOf(answer).trim();
        if (text === "") return undefined;
        const addressed: Addressed[] = [];
        // A thread the run already posted in, and the triggerRef of every message it opened a Ticket for: both are
        // answers the person can read, so the final text would repeat them.
        const answeredThreads = new Set<string>();
        const answeredTriggers = new Set<string>();
        for (const entry of entries) {
          for (const message of entry.model ?? []) {
            if (message.role === "assistant") {
              for (const part of message.content) {
                if (part.type !== "toolCall" || !ANSWERED_BY_TOOL.has(part.name)) continue;
                const args = part.arguments as { threadKey?: unknown; triggerRef?: unknown } | undefined;
                if (typeof args?.threadKey === "string") answeredThreads.add(args.threadKey);
                if (typeof args?.triggerRef === "string") answeredTriggers.add(args.triggerRef);
              }
            }
            if (entry.kind === "pivot.trigger" && message.role === "user") addressed.push(...addressedIn(textOf(message)));
          }
        }
        for (const { triggerRef, threadKey } of addressed) {
          if (answeredThreads.has(threadKey) || answeredTriggers.has(triggerRef)) continue;
          await rt.telemetry.startSpan({ name: "pivot.main-answer", attributes: { triggerRef } }, () =>
            rt.api.reply({ threadKey: makeThreadKey(threadKey), text, idempotencyKey: `main-answer:${triggerRef}` }),
          );
        }
      } catch (error) {
        rt.reportExtension(error);
      }
      return undefined;
    },
  });
}
