import type { Context } from "@earendil-works/chord";
import type { Message } from "@earendil-works/pi-ai";
import { GenerationTask, hook, type EntryRecord, type HookApi, type HookRegistration, type RunSummary } from "@earendil-works/pi-durable";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import type { Runtime } from "./runtime-context.ts";

// A Main run's last word is the answer. Every addressed message from a messenger that the run handled and did not
// already answer in its own thread gets the run's final text, in that thread, once. This replaced the reply guard
// (6ad1af2), which nudged the model to call `reply` and sent the text itself only when the nudge failed: the
// requirement is that a person gets an answer, and making the model call a tool for it was the means that kept
// failing on flash-class models (packages/e2e/eval/reply-channel). `reply` stays for answering in another thread, or
// before the run ends.
//
// `create_ticket` is not an answer: it posts the start notice in the Ticket's thread, which is not the trigger's
// thread. Treating it as one discarded the turn's explanation whenever a person both asked for work and was told
// something about it: 12 of the 49 dev Discord triggers on the auto-post's first day carried text the person never
// got. The only thing that suppresses this post is a duplicate: the same thread already got this run's text, through
// `reply` or through this hook. A Ticket's ack and the trigger's explanation are different threads, so both are posted.
//
// A Report relay is the second such input (2026-11-12): its card names the thread the result belongs in (`reply in
// thread X`) when the Ticket's thread has a channel, and before this the result reached the person only if the model
// happened to call `reply` (verify-pivot run 20261112-012254: a completed Discord Ticket whose thread held only the
// ack). An `idle` or `progress` Report still asks for nothing.
//
// An empty final text is a choice to stay silent. An unaddressed message and a source without a messenger (the
// user entry's HTTP requests) are not answered this way: their text stays in Main's conversation, as before.
//
// It runs after the answer is committed (`afterRun`), never before: work in `onYield` holds the answer's commit back,
// and a stop in that window makes the next process ask the model again. The idempotency key is the trigger's, so a
// replay or a Recovery that runs this hook again posts nothing twice.

// A tool that answers the person itself: `reply` posts in a thread the run names.
const ANSWERED_BY_TOOL = new Set(["reply"]);
// A run is read in pages up to this many entries; a Main run is far shorter.
const RUN_MAX = 400;
const PAGE = 100;

function textOf(message: Message): string {
  const content = message.content as string | readonly { type: string; text?: string }[];
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

// A card that asks for the run's final text in a thread: a person's addressed message, or a Ticket's Report whose card
// names the thread. `key` is the reply's idempotency key, so a replay or a Recovery posts nothing twice.
interface Answer {
  readonly key: string;
  readonly threadKey: string;
  readonly attribute: string;
}

// Report states that ask a person nothing: a heartbeat, and the "nothing to do right now" report.
const QUIET_REPORT_STATES: ReadonlySet<string> = new Set(["progress", "idle"]);

// Only a card that asks for an answer matches: a Watchdog or console card says "answer in plain text" and never does.
function answersIn(entry: EntryRecord, text: string): Answer[] {
  const found: Answer[] = [];
  for (const card of text.split("\n\n---\n\n")) {
    const head = /^\[trigger (\S+)\]/.exec(card);
    const answer = /^answer: in thread (\S+)/m.exec(card);
    if (head && answer && /^addressed to Pivot: yes$/m.test(card)) {
      found.push({ key: `main-answer:${head[1]!}`, threadKey: answer[1]!, attribute: `triggerRef:${head[1]!}` });
    }
  }
  if (entry.kind !== "pivot.report") return found;
  const data = entry.data as { ticketId?: unknown; state?: unknown; seq?: unknown } | undefined;
  if (typeof data?.ticketId !== "string" || typeof data.state !== "string" || QUIET_REPORT_STATES.has(data.state)) return found;
  // Only the card that names a thread: without a channel it says the answer stays in this conversation.
  const thread = /^\[report ticket \S+\] state: \w+; reply in thread (\S+)$/m.exec(text);
  if (thread === null) return found;
  const seq = typeof data.seq === "number" ? data.seq : 0;
  found.push({ key: `main-answer:report:${data.ticketId}:${seq}`, threadKey: thread[1]!, attribute: `report:${data.ticketId}:${seq}` });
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
        // The threads that already got this run's text: one the model answered with `reply`, and one this loop
        // posted in already. Only a duplicate is suppressed; a Ticket's ack goes to another thread, so it does not
        // count as this run's text having reached the person's thread.
        const answeredThreads = new Set<string>();
        const answers: Answer[] = [];
        for (const entry of entries) {
          for (const message of entry.model ?? []) {
            if (message.role === "assistant") {
              for (const part of message.content) {
                if (part.type !== "toolCall" || !ANSWERED_BY_TOOL.has(part.name)) continue;
                const args = part.arguments as { threadKey?: unknown } | undefined;
                if (typeof args?.threadKey === "string") answeredThreads.add(args.threadKey);
              }
            }
            if (message.role === "user" && (entry.kind === "pivot.trigger" || entry.kind === "pivot.report")) {
              answers.push(...answersIn(entry, textOf(message)));
            }
          }
        }
        for (const answer of answers) {
          if (answeredThreads.has(answer.threadKey)) continue;
          const [attribute, value] = answer.attribute.split(/:(.*)/s) as [string, string];
          await rt.telemetry.startSpan({ name: "pivot.main-answer", attributes: { [attribute]: value } }, () =>
            rt.api.reply({ threadKey: makeThreadKey(answer.threadKey), text, idempotencyKey: answer.key }),
          );
          answeredThreads.add(answer.threadKey);
        }
      } catch (error) {
        rt.reportExtension(error);
      }
      return undefined;
    },
  });
}
