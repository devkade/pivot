// One composer send answers one named question, without a Main turn. A failed request keeps its id for retry.

import type { Context } from "./context.ts";
import { answerInterview, type InterviewAnswer } from "./answer-delivery.ts";
export { answerInterview, type InterviewAnswer } from "./answer-delivery.ts";
import { message } from "./context.ts";
import { destinationOf, reportEntry, ticketOf } from "./selectors.ts";
import { type State, viewKey } from "../store.ts";
import type { View } from "../types.ts";
import { draftKey } from "./saved.ts";
import { inboxActions } from "./inbox.ts";
import { askingReportSeq } from "../inbox.ts";

export const answerChoiceKey = (ticketId: string, questionId: string): string => JSON.stringify([ticketId, questionId]);

export function answeringQuestion(state: State, view: View) {
  const ticket = ticketOf(state, view);
  if (!ticket || (view.kind === "ticket" && destinationOf(state, view).to !== "ticket")) return undefined;
  const selected = state.answerTargets.get(ticket.ticketId);
  if (selected === null) return undefined;
  const entry = view.kind === "report" ? reportEntry(state, view) : undefined;
  // Ticket selections can outlive a tab switch. A Report may only answer its own questions, even when one is staged.
  const questions = (ticket.questions ?? []).filter((question) => view.kind !== "report" || (question.reportSeq ?? (entry === undefined ? undefined : askingReportSeq([entry], ticket.ticketId, question.id))) === view.seq);
  return questions.find((question) => question.id === selected) ?? questions.findLast((question) => question.id !== undefined);
}

async function sendAnswer(ctx: Context, view: View, text: string): Promise<boolean> {
  const ticket = ticketOf(ctx.state, view);
  const question = answeringQuestion(ctx.state, view);
  if (!ticket || !question?.id) return false;
  const key = viewKey(view);
  const choiceKey = answerChoiceKey(ticket.ticketId, question.id);
  const choice = ctx.state.answerChoices.get(choiceKey);
  const comment = text.trim();
  const body = choice ? `선택: ${choice.label}${comment ? ` / 추가 의견: ${comment}` : ""}` : comment;
  if (!body || ctx.state.sending.has(key)) return false;
  const retryKey = `pivot.answer.retry.${key}`;
  const answers = [{ questionId: question.id, text: body }];
  const signature = JSON.stringify({ ticketId: ticket.ticketId, answers });
  const previous = ctx.storage.getItem(retryKey);
  const split = previous?.indexOf("\n") ?? -1;
  const id = previous && split > 0 && previous.slice(split + 1) === signature ? previous.slice(0, split) : ctx.randomId();
  ctx.storage.setItem(retryKey, `${id}\n${signature}`);
  ctx.state.sending.add(key);
  ctx.state.errors.delete(key);
  ctx.store.emit("composer", key);
  try {
    if (view.kind === "report") {
      const entry = reportEntry(ctx.state, view);
      const remaining = (ticket.questions ?? []).flatMap((item) => item.id && item.id !== question.id && (item.reportSeq ?? (entry === undefined ? undefined : askingReportSeq([entry], ticket.ticketId, item.id))) === view.seq ? [item.id] : []);
      await inboxActions(ctx).answerReport(view, answers, id, remaining);
    } else {
      await answerInterview(ctx, ticket.ticketId, answers, id);
    }
    ctx.storage.removeItem(retryKey);
    if (ctx.state.answerChoices.get(choiceKey) === choice) ctx.state.answerChoices.delete(choiceKey);
    ctx.state.answerTargets.delete(ticket.ticketId);
    if (ctx.storage.getItem(draftKey(view)) === text) ctx.storage.removeItem(draftKey(view));
    ctx.store.emit("sent", key);
    return true;
  } catch (error) {
    ctx.state.errors.set(key, message(error));
    return false;
  } finally {
    ctx.state.sending.delete(key);
    ctx.store.emit("composer", key);
    ctx.store.emit("tickets");
  }
}

export function answerActions(ctx: Context) {
  return {
    sendAnswer: (view: View, text: string) => sendAnswer(ctx, view, text),
    selectAnswer: (ticketId: string, questionId: string | null | undefined) => {
      if (questionId === undefined) ctx.state.answerTargets.delete(ticketId);
      else ctx.state.answerTargets.set(ticketId, questionId);
      if (typeof questionId === "string") ctx.state.targets.set(viewKey({ kind: "ticket", id: ticketId }), "ticket");
      ctx.store.emit("tickets");
    },
    chooseAnswer: (ticketId: string, questionId: string, choice: { readonly key: string; readonly label: string }, seq?: number) => {
      ctx.state.answerChoices.set(answerChoiceKey(ticketId, questionId), { ...choice, ...(seq === undefined ? {} : { seq }) });
      ctx.state.answerTargets.set(ticketId, questionId);
      ctx.state.targets.set(viewKey({ kind: "ticket", id: ticketId }), "ticket");
      ctx.store.emit("tickets");
    },
    /** A new retry key for one Interview card submission (the page's own id for a sent request). */
    newAnswerId: (): string => ctx.randomId(),
    /** Answers one Interview card and re-reads the Tickets, so its questions leave every open list. */
    answerInterview: (ticketId: string, answers: readonly InterviewAnswer[], clientMessageId: string): Promise<void> => answerInterview(ctx, ticketId, answers, clientMessageId),
  };
}
