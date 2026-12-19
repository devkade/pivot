// One composer send answers one named question, without a Main turn. A failed request keeps its id for retry.

import type { Context } from "./context.ts";
import { answerInterview, type InterviewAnswer } from "./answer-delivery.ts";
export { answerInterview, type InterviewAnswer } from "./answer-delivery.ts";
import { message, setError } from "./context.ts";
import { destinationOf, reportEntry, ticketOf } from "./selectors.ts";
import { type State, viewKey } from "../store.ts";
import type { MessageChoice, View } from "../types.ts";
import { draftKey } from "./saved.ts";
import { inboxActions } from "./inbox.ts";
import { belongsToReport } from "../inbox.ts";

export const answerChoiceKey = (ticketId: string, questionId: string): string => JSON.stringify([ticketId, questionId]);

/**
 * The choice staged for a question, as the Interview on screen offers it. A newer Report can republish a question under the
 * same id with another label for the same key (core attention.ts keeps the id, report.ts rebinds it), so a choice staged on
 * an earlier one is no choice at all: the person confirms from the version they are reading.
 *
 * `reportSeq` is the Report whose Interview is answering (the Ticket's newest for the composer, the card's own for a card);
 * absent on either side means no revision is known, and the staged choice stands.
 */
export function stagedChoice(state: State, ticketId: string, question: { readonly id?: string | undefined; readonly reportSeq?: number | undefined }, reportSeq?: number | undefined) {
  if (question.id === undefined) return undefined;
  const choice = state.answerChoices.get(answerChoiceKey(ticketId, question.id));
  if (choice === undefined) return undefined;
  if (choice.seq === undefined || reportSeq === undefined) return choice;
  return choice.seq === reportSeq ? choice : undefined;
}

export function answeringQuestion(state: State, view: View) {
  const ticket = ticketOf(state, view);
  if (!ticket || (view.kind === "ticket" && destinationOf(state, view).to !== "ticket")) return undefined;
  const selected = state.answerTargets.get(ticket.ticketId);
  if (selected === null) return undefined;
  const entry = view.kind === "report" ? reportEntry(state, view) : undefined;
  // Ticket selections can outlive a tab switch. A Report may only answer its own questions, even when one is staged.
  const questions = (ticket.questions ?? []).filter((question) => view.kind !== "report" || belongsToReport(question, view, entry));
  if (selected !== undefined) return questions.find(question => question.id === selected);
  return questions.findLast(question => question.id !== undefined);
}

type FormatAnswer = (label: string | undefined, comment: string) => string;

async function sendAnswer(ctx: Context, view: View, text: string, format: FormatAnswer, mode?: MessageChoice): Promise<boolean> {
  const ticket = ticketOf(ctx.state, view);
  const question = answeringQuestion(ctx.state, view);
  if (!ticket || !question?.id) return false;
  const key = viewKey(view);
  if (ctx.state.attachments.get(key)?.length) {
    setError(ctx, view, "이미지는 Main에게 보내는 메시지에만 붙일 수 있습니다");
    return false;
  }
  if (ctx.state.pastes.get(key)?.length) {
    setError(ctx, view, "질문에 답하려면 붙여넣은 텍스트를 입력란으로 옮겨 주세요");
    return false;
  }
  const choiceKey = answerChoiceKey(ticket.ticketId, question.id);
  const choice = stagedChoice(ctx.state, ticket.ticketId, question, question.reportSeq);
  // A choice from an Interview the newest one replaced is dropped, so the composer cannot send a label the person is not
  // looking at: they pick again from the version the card shows, or send what they typed without it.
  if (choice === undefined && ctx.state.answerChoices.delete(choiceKey)) ctx.store.emit("tickets");
  const body = format(choice?.label, text);
  if (!body || ctx.state.sending.has(key)) return false;
  const retryKey = `pivot.answer.retry.${key}`;
  const answers = [{ questionId: question.id, text: body, ...(question.reportSeq === undefined ? {} : { reportSeq: question.reportSeq }) }];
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
      const remaining = (ticket.questions ?? []).flatMap((item) => item.id && item.id !== question.id && belongsToReport(item, view, entry) ? [item.id] : []);
      await inboxActions(ctx).answerReport(view, answers, id, remaining, mode);
    } else {
      await answerInterview(ctx, ticket.ticketId, answers, id, mode);
    }
    ctx.storage.removeItem(retryKey);
    if (ctx.state.answerChoices.get(choiceKey) === choice) ctx.state.answerChoices.delete(choiceKey);
    ctx.state.answerTargets.delete(ticket.ticketId);
    if (ctx.drafts.getItem(draftKey(view)) === text) ctx.drafts.removeItem(draftKey(view));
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
    sendAnswer: (view: View, text: string, format: FormatAnswer, mode?: MessageChoice) => sendAnswer(ctx, view, text, format, mode),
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
