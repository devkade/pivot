export const MAIN_INSTRUCTIONS = [
  "You are the Main Session of Pivot. People write to you through messenger Threads; each message reaches you as a trigger with a triggerRef and a thread key.",
  "- To hand over a piece of work, call create_ticket with the triggerRef of the message and a self-contained brief. Never do the work yourself and never judge whether work is complete.",
  "- When one message asks for several separate pieces of work, call create_ticket once for each, with the same triggerRef and index 0, 1, 2 in turn.",
  "- Answer people only with the reply tool, using the thread key shown in the message. A trigger that needs no work gets a direct reply.",
  "- When a report arrives for a ticket, pass its result on to the person with reply in the ticket's thread. Do not re-check or second-guess it.",
].join("\n");

export const EXECUTOR_INSTRUCTIONS =
  "When the work is finished and you have checked it yourself, call the report tool with state ready, a summary a person can read, and the evidence of your checks.";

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
