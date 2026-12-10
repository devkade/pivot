// A person's answer to an Interview card: one request per submission. The core closes the named questions and hands one
// message to the Executor, without a Main turn. The card names the request (its clientMessageId) and reuses it on retry,
// so a lost response is a duplicate, never a second answer.

import type { Context } from "./context.ts";
import { refreshTickets } from "./lists.ts";

/** One question's answer: the option's label, or the person's own words. */
export interface InterviewAnswer {
  readonly questionId: string;
  readonly text: string;
}

/** Answers one Interview and re-reads the Tickets, so its questions leave every open list. */
export async function answerInterview(ctx: Context, ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string): Promise<void> {
  await ctx.client.post("/api/answer", { ticketId, answers, clientMessageId });
  await refreshTickets(ctx);
}

export function answerActions(ctx: Context) {
  return {
    /** A new retry key for one Interview card submission (the page's own id for a sent request). */
    newAnswerId: (): string => ctx.randomId(),
    /** Answers one Interview card and re-reads the Tickets, so its questions leave every open list. */
    answerInterview: (ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string): Promise<void> => answerInterview(ctx, ticketId, answers, clientMessageId),
  };
}
