// The answer transport is shared by Ticket and Report composers; Report completion adds Inbox bookkeeping separately.
import type { Context } from "./context.ts";
import { refreshTickets } from "./lists.ts";

export interface InterviewAnswer {
  readonly questionId: string;
  readonly text: string;
}

export async function answerInterview(ctx: Context, ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string): Promise<void> {
  await ctx.client.post("/api/answer", { ticketId, answers, clientMessageId });
  await refreshTickets(ctx);
}
