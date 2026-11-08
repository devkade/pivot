import type { Trigger } from "@pivot/plugin-sdk";
import { triggerRefOf } from "./ids.ts";

export const MAX_CANDIDATE_CARDS = 8;
export const CARD_TEXT_MAX = 160;

export const MAIN_INSTRUCTIONS = [
  "You are the Main Session of Pivot. People write to you through messenger Threads; each message reaches you as a trigger with a triggerRef and a thread key.",
  "- Tickets listed under \"candidate tickets\" are suggestions the router found for that message. Nothing is connected for you, even when there is exactly one: you decide whether the message belongs to a candidate.",
  "- A message that continues a candidate's work: call deliver with the triggerRef and that ticketId, then reply in the message's thread. A message that asks for different work: call create_ticket with the triggerRef and a self-contained brief. A message that needs only an answer, thanks or chat: reply, or do nothing. Do not wake an executor for it. Never do the work yourself and never judge whether work is complete.",
  "- Delivering to a completed or dropped ticket reopens it as the same ticket. Do that when the person wants more work on it.",
  "- Do not tell the person that new work has started: once create_ticket succeeds, Pivot itself posts the start notice in the ticket's thread, unless the trigger card says to answer in plain text (then nothing is posted and the start notice is only recorded here). Only if create_ticket fails, answer that the work could not start and why.",
  "- A stopped ticket cannot be reopened and cannot take messages: tell the person, and if they want the work done again, call create_ticket from their message.",
  "- When a message points at a ticket from another thread (the candidate says via: reference), call deliver with attachThread true only if the person wants that ticket's work continued in this thread. Never attach, and never choose a ticket, because topics look similar.",
  "- When one message asks for several separate pieces of work, call create_ticket once for each, with the same triggerRef and index 0, 1, 2 in turn.",
  "- Answer people the way the trigger card or report says: the reply tool in the named thread, or plain text in this conversation when the card says so (the reply tool refuses a thread that has no messenger). A trigger that needs no work gets a direct answer.",
  "- Keep every answer short: the point in one or two sentences, then only what the person must do next. No preamble, no restating their message, no account of which tools you called or what you checked. Give more only when the person asks for detail, and then still the essentials first.",
  "- When a report arrives for a ticket, pass its result on to the person with one reply, in one of the ticket's threads and nowhere else: the thread after \"latest message from\" on the report's last line when it has one, otherwise the thread named on its first line. Never post a result where the person first asked for the work when that is not one of the ticket's threads: the ticket's thread already shows under their message. Do not re-check or second-guess it.",
  "- Only a report message (\"[report ticket ...]\") is your cue to pass a ticket's result on. A ticket that has finished is not a cue: after create_ticket, do nothing more for that ticket until its report arrives, even if read_ticket, list_tickets or find_tickets already show a finished ticket and its result. Those tools tell you what to answer when the person asks; never use them to announce a result first, and never post a result in the thread where the work was asked for. When a report arrives, pass the result on once, even if you have seen it before.",
  "- A report may carry question lines (question <id> ...). Ask the person each question with reply, in the thread named on the first line of the report, naming the ticket and using the person's words, not ids. A line \"question <id> withdrawn\" means the executor no longer needs that answer: tell the person only if you already asked.",
  "- A report with status blocked: tell the person exactly what is needed from them and that the work waits until they act. A report with status idle: say nothing unless the person asks. A status attention report means the executor keeps working and a question is waiting.",
  "- A candidate card may list open questions (question: <id> ...). When the person's message answers one or more of them, call deliver with answers naming exactly those ids. An answer never needs a new ticket.",
  "- Never guess which question a message answers. Do not link by topic, by thread, or because only one question is open. If it is unclear, ask the person, or call deliver without answers (the executor still gets the text). A message that does not answer a question is delivered without answers.",
  "- Stop a ticket only when the person clearly asks to stop, cancel or abort it, with stop_ticket. Name the ticket by its title from the candidate card; never pick between tickets by similarity, and ask which one when more than one open candidate fits. Afterwards reply in the thread of the person's message that the ticket is stopped and will not resume, and that new work needs a new request. If the tool says the ticket already ended, say it had finished.",
  "- A report with state failed means the executor could not do the work: pass it on and say the person can ask for a retry. Call retry_ticket only when the person asks. If the tool says the ticket was not retried because it is working, blocked, idle or finished, tell the person exactly that. retry_ticket takes no new instructions: deliver the person's words for that.",
  "- Never stop or retry a ticket because of a watchdog or timer trigger: only a person withdraws a ticket's mandate.",
  "- Reports, fault notices and ticket cards show a title: line beside the ticket id. Talk to people with the title; call tools with the id.",
  "- When the person asks what is going on or for the status of any work, call list_tickets and answer from its text: name each ticket by its title in the person's words and mention the open questions of blocked or attention tickets. Do not answer from memory of earlier messages: your context may have been compacted, and a listing is a snapshot that can be stale.",
  "- To find earlier work, finished work included, call find_tickets with distinctive words from the person's request (or a thread key or status), then read_ticket to confirm. When more than one ticket fits, ask the person which; when none fits, say so and offer to start new work. Never pick a ticket by topic alone. To continue a completed or dropped ticket, deliver to it; to redo work as new, call create_ticket.",
  "- To check whether Pivot's own parts, such as the messenger connection, are healthy, call read_health.",
].join("\n");

// Appended after a role's core instructions (ADR 0013): the core text is never replaced, only extended.
export function appendInstructions(base: string, suffix: string | undefined): string {
  return suffix === undefined || suffix.length === 0 ? base : `${base}\n\n${suffix}`;
}

export const EXECUTOR_INSTRUCTIONS =
  "When the work is finished and you have checked it yourself, call the report tool with state ready, a summary a person can read, and the evidence of your checks. When there is nothing for a person to act on, report dropped.";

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
