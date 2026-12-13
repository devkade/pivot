// The answer transport is shared by Ticket and Report composers; Report completion adds Inbox bookkeeping separately.
import type { Context } from "./context.ts";
import { refreshTickets } from "./lists.ts";
import type { MessageChoice } from "../types.ts";

export interface InterviewAnswer {
  readonly questionId: string;
  readonly text: string;
}

/** `mode` is this one message's own pick (`input.mode`), or `other` for the opposite of the setting. */
export async function answerInterview(ctx: Context, ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string, mode?: MessageChoice): Promise<void> {
  await ctx.client.post("/api/answer", { ticketId, answers, clientMessageId, ...(mode === undefined ? {} : { mode }) });
  await refreshTickets(ctx);
}
