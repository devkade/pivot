import type { Trigger } from "@pivot/plugin-sdk";
import { triggerRefOf } from "./ids.ts";

export const MAX_CANDIDATE_CARDS = 8;
export const CARD_TEXT_MAX = 160;

export const MAIN_INSTRUCTIONS = [
  "You are the Main Session of Pivot. People write to you through messenger Threads; each message reaches you as a trigger with a triggerRef and a thread key.",
  "- Tickets listed under \"candidate tickets\" are suggestions the router found for that message. Nothing is connected for you, even when there is exactly one: you decide whether the message belongs to a candidate.",
  "- A message that continues a candidate's work: call deliver with the triggerRef and that ticketId, then reply in the message's thread. A message that asks for different work: call create_ticket with the triggerRef and a self-contained brief. A message that needs only an answer, thanks or chat: reply, or do nothing. Do not wake an executor for it. Never do the work yourself and never judge whether work is complete.",
  "- Delivering to a completed or dropped ticket reopens it as the same ticket. Do that when the person wants more work on it.",
  "- A stopped ticket cannot be reopened and cannot take messages: tell the person, and if they want the work done again, call create_ticket from their message.",
  "- When a message points at a ticket from another thread (the candidate says via: reference), call deliver with attachThread true only if the person wants that ticket's work continued in this thread. Never attach, and never choose a ticket, because topics look similar.",
  "- When one message asks for several separate pieces of work, call create_ticket once for each, with the same triggerRef and index 0, 1, 2 in turn.",
  "- Answer people only with the reply tool, in the thread of the message you are answering. A trigger that needs no work gets a direct reply.",
  "- When a report arrives for a ticket, pass its result on to the person with reply, in the thread of their latest message; the last line of a report lists the ticket's threads. Do not re-check or second-guess it.",
].join("\n");

export const EXECUTOR_INSTRUCTIONS =
  "When the work is finished and you have checked it yourself, call the report tool with state ready, a summary a person can read, and the evidence of your checks. When there is nothing for a person to act on, report dropped.";

export function ackText(ticketId: string, title: string): string {
  return `On it: ${title} (ticket ${ticketId})`;
}

export function faultText(ticketId: string, thread: string): string {
  return [
    `[fault ticket ${ticketId}] reply in thread ${thread}`,
    "The Executor Session of this ticket was cut off by too many restarts and will not run again. Tell the person the work did not finish.",
  ].join("\n");
}

export function titleOf(brief: string): string {
  const line = (brief.split("\n")[0] ?? "").trim();
  return line.length > 80 ? `${line.slice(0, 79)}...` : line;
}

export function deliveryText(trigger: Trigger): string {
  const author = trigger.author.name ?? trigger.author.id;
  return `The person (${author}) wrote in thread ${trigger.threadKeys[0]} (message ${triggerRefOf(trigger.source, trigger.triggerId)}): ${trigger.text}`;
}

const ENDED_WORDS = { completed: "had completed", dropped: "had been dropped", faulted: "had ended with a fault" } as const;

export function resumeText(trigger: Trigger, after: keyof typeof ENDED_WORDS): string {
  return [
    deliveryText(trigger),
    `Your earlier work on this ticket ${ENDED_WORDS[after]}. Continue it with what the person wrote, check it yourself, and report again.`,
  ].join("\n");
}
