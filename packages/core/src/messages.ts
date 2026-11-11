import type { Trigger } from "@pivot/extension-api";
import { triggerRefOf } from "./ids.ts";
import { readInstruction, readSections } from "./instruction-files.ts";

export const MAX_CANDIDATE_CARDS = 8;
export const CARD_TEXT_MAX = 160;

export const MAIN_INSTRUCTIONS = readInstruction("main.md");

// The fixed directive sentences of the cards and notices Main and Executors read; the values that vary stay in code.
const CARDS = readSections("cards.md");
const card = (key: string): string => {
  const text = CARDS[key];
  if (text === undefined) throw new Error(`cards.md has no section "${key}"`);
  return text;
};

// Appended after a role's core instructions: the core text is never replaced, only extended.
export function appendInstructions(base: string, suffix: string | undefined): string {
  return suffix === undefined || suffix.length === 0 ? base : `${base}\n\n${suffix}`;
}


// How Main answers a person: the reply tool in the thread when the source has a messenger, plain text otherwise.
const PLAIN_ANSWER = "answer in plain text in this conversation";

export function answerHow(threadKey: string, hasMessenger: boolean): string {
  return hasMessenger ? `reply in thread ${threadKey}` : PLAIN_ANSWER;
}

// The answer line of a card Main reads for a person's message. With a messenger it also says the reply tool is the only
// way out: measured on pivot-dev's flash model, a rule here, next to the message, held where the same rule in main.md did not.
// Without the reply guard the line is exactly what it was.
export function answerLine(threadKey: string, hasMessenger: boolean, replyGuard: boolean): string {
  const line = `answer: ${answerHow(threadKey, hasMessenger)}`;
  return hasMessenger && replyGuard ? `${line} (${card("reply-channel")})` : line;
}

// The one message the reply guard adds when a Main run ended in text that reached no one (reply-guard.ts). The first line
// names the trigger and thread the way a card does, so the model knows where the answer goes.
export function replyNudgeText(triggerRef: string, threadKey: string): string {
  return `[no reply sent for trigger ${triggerRef}] answer: reply in thread ${threadKey}\n${card("reply-nudge")}`;
}

// `displayId`: `<slug>-<ticketId>`, or the bare id for a Ticket whose title left no slug (slug.ts).
export function ackText(displayId: string, title: string): string {
  return `On it: ${title} (ticket ${displayId})`;
}

export function faultText(displayId: string, thread: string, title: string, hasMessenger = true): string {
  return [
    `[fault ticket ${displayId}] ${answerHow(thread, hasMessenger)}`,
    card("fault"),
    `title: ${title}`,
  ].join("\n");
}

export function titleOf(brief: string): string {
  const line = (brief.split("\n")[0] ?? "").trim();
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

// The text of one heartbeat (S10), the words a person reads in the ticket's thread. Elapsed time is outside the content the
// throttle compares, so repeating a step with only the clock moved is not news. The parts arrive already clipped by
// `progress.ts`, which owns the limits.
export function progressText(
  input: { readonly step: string; readonly detail?: string; readonly blocker?: string },
  elapsedMs: number,
): string {
  const parts = [input.step, ...(input.detail === undefined ? [] : [input.detail]), ...(input.blocker === undefined ? [] : [`waiting on: ${input.blocker}`])];
  return `${parts.join(" — ")}${elapsedMs >= 60_000 ? ` (for ${Math.floor(elapsedMs / 60_000)}m)` : ""}`;
}

// F2b: the notice Main gets when fan-out hands a Trigger straight to a Ticket's Executor. Not a decision card like the
// ordinary relay: Main may only stop the ticket (create_ticket and deliver refuse it), so there is no candidate block.
export function fanoutNoticeText(trigger: Trigger, ticketId: string, reason: string): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  return [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${trigger.threadKeys[0]}`,
    `ticket ${ticketId} took it: ${reason}`,
    card("fanout-action"),
  ].join("\n");
}

export function deliveryText(trigger: Trigger): string {
  const author = trigger.author.name ?? trigger.author.id;
  return `The person (${author}) wrote in thread ${trigger.threadKeys[0]} (message ${triggerRefOf(trigger.source, trigger.triggerId)}): ${trigger.text}`;
}

// The text of an answer: every answered question with its id and text, then the person's words.
export function answerText(trigger: Trigger, questions: readonly { readonly id: string; readonly text: string }[]): string {
  const answered = questions.map((question) => `${question.id} (${question.text.replace(/\s+/g, " ").trim()})`).join("; ");
  return [`This answers your question${questions.length === 1 ? "" : "s"}: ${answered}`, deliveryText(trigger)].join("\n");
}

// Appended to a plain delivery while questions are still open, so the Executor can withdraw what the message made moot.
export function openQuestionsLine(questions: readonly { readonly id: string; readonly text: string }[]): string {
  return `${card("open-questions")}: ${questions.map((question) => `${question.id} (${question.text.replace(/\s+/g, " ").trim()})`).join("; ")}`;
}

// The brief of a retried Assignment: the failed Report's text is data for the Executor, not an instruction to Pivot.
export function retryText(report: { readonly text: string } | null | undefined): string {
  return [
    card("retry-failed-head"),
    `You reported: ${report?.text ?? "(no text)"}`,
    card("retry-failed-tail"),
  ].join("\n");
}

export function retryFaultText(): string {
  return card("retry-fault");
}

// The first Assignment of a retry that moves the Ticket to another Executor, which starts without the earlier session.
export function retrySwitchText(brief: string, earlier: string | undefined): string {
  return [
    card("retry-switch-head"),
    ...(earlier === undefined ? [] : [`It reported: ${earlier}`]),
    "The ticket's brief:",
    brief,
  ].join("\n");
}

export const SWITCHED_RESULT_TEXT = "Ended by a retry on another Executor; the work continues in a new period.";

// What a trigger card tells Main about the Executors it can choose between; shown only when there is a choice.
export function executorsLine(executors: readonly { readonly id: string; readonly description: string }[], defaultId: string): string {
  const list = executors.map((item) => `${item.id}${item.id === defaultId ? " (default)" : ""}: ${item.description}`).join(" | ");
  return `${card("executors-choice")}: ${list}`;
}

const ENDED_WORDS = { completed: "had completed", dropped: "had been dropped", faulted: "had ended with a fault" } as const;

export function resumeText(trigger: Trigger, after: keyof typeof ENDED_WORDS): string {
  return [
    deliveryText(trigger),
    `Your earlier work on this ticket ${ENDED_WORDS[after]}. ${card("resume-continue")}`,
  ].join("\n");
}
