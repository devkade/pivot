import type { Trigger } from "@pivot/plugin-sdk";
import { triggerRefOf } from "./ids.ts";
import { readInstruction } from "./instruction-files.ts";

export const MAX_CANDIDATE_CARDS = 8;
export const CARD_TEXT_MAX = 160;

export const MAIN_INSTRUCTIONS = readInstruction("main.md");

// Appended after a role's core instructions (ADR 0013): the core text is never replaced, only extended.
export function appendInstructions(base: string, suffix: string | undefined): string {
  return suffix === undefined || suffix.length === 0 ? base : `${base}\n\n${suffix}`;
}


// How Main answers a person: the reply tool in the thread when the source has a messenger, plain text otherwise.
export const PLAIN_ANSWER = "answer in plain text in this conversation";

export function answerHow(threadKey: string, hasMessenger: boolean): string {
  return hasMessenger ? `reply in thread ${threadKey}` : PLAIN_ANSWER;
}

export function ackText(ticketId: string, title: string): string {
  return `On it: ${title} (ticket ${ticketId})`;
}

export function faultText(ticketId: string, thread: string, title: string, hasMessenger = true): string {
  return [
    `[fault ticket ${ticketId}] ${answerHow(thread, hasMessenger)}`,
    "The Executor Session of this ticket was cut off by too many restarts and will not run again. Tell the person the work did not finish.",
    `title: ${title}`,
  ].join("\n");
}

export function titleOf(brief: string): string {
  const line = (brief.split("\n")[0] ?? "").trim();
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
}

// F2b: the notice Main gets when fan-out hands a Trigger straight to a Ticket's Executor. Not a decision card like the
// ordinary relay: Main may only stop the ticket (create_ticket and deliver refuse it), so there is no candidate block.
export function fanoutNoticeText(trigger: Trigger, ticketId: string, reason: string): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  return [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${trigger.threadKeys[0]}`,
    `ticket ${ticketId} took it: ${reason}`,
    "the only action here is stop_ticket: create_ticket and deliver refuse this Trigger while it is owned",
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
  return `Open questions still waiting for an answer: ${questions.map((question) => `${question.id} (${question.text.replace(/\s+/g, " ").trim()})`).join("; ")}`;
}

// The brief of a retried Assignment: the failed Report's text is data for the Executor, not an instruction to Pivot.
export function retryText(report: { readonly text: string } | null | undefined): string {
  return [
    "Your last attempt on this ticket ended with a report of failure.",
    `You reported: ${report?.text ?? "(no text)"}`,
    "Find the cause, fix it, check your work yourself and report again.",
  ].join("\n");
}

export function retryFaultText(): string {
  return "Your earlier session on this ticket was cut off by too many restarts. Continue the work from where it stands, check it yourself and report again.";
}

// The first Assignment of a retry that moves the Ticket to another Executor, which starts without the earlier session.
export function retrySwitchText(brief: string, earlier: string | undefined): string {
  return [
    "Another Executor worked on this ticket before you and could not finish it. Do the work from the start, check it yourself and report.",
    ...(earlier === undefined ? [] : [`It reported: ${earlier}`]),
    "The ticket's brief:",
    brief,
  ].join("\n");
}

export const SWITCHED_RESULT_TEXT = "Ended by a retry on another Executor; the work continues in a new period.";

// What a trigger card tells Main about the Executors it can choose between; shown only when there is a choice.
export function executorsLine(executors: readonly { readonly id: string; readonly description: string }[], defaultId: string): string {
  const list = executors.map((item) => `${item.id}${item.id === defaultId ? " (default)" : ""}: ${item.description}`).join(" | ");
  return `executors (pass an id as the executor of create_ticket or retry_ticket only when the person names one or the work clearly fits it; otherwise omit it): ${list}`;
}

const ENDED_WORDS = { completed: "had completed", dropped: "had been dropped", faulted: "had ended with a fault" } as const;

export function resumeText(trigger: Trigger, after: keyof typeof ENDED_WORDS): string {
  return [
    deliveryText(trigger),
    `Your earlier work on this ticket ${ENDED_WORDS[after]}. Continue it with what the person wrote, check it yourself, and report again.`,
  ].join("\n");
}
