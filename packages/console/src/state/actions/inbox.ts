// The Inbox's writes: opening a Report, handling one, taking it back, making it fresh again, and setting a question
// aside. The marks live in the core (GET/POST /api/inbox), so every browser reads one list; the actions only send the
// action and take the answer. A Report row opens that Report as its own document; Main still holds the arrival the core
// admitted, and the document can open Main on it. v29p's 확인함 handles a Report quietly (`how: "read"`): nobody is told.

import type { InboxMark, InboxMarks, InboxReportRef, MessageChoice, View } from "../types.ts";
import { answerInterview, type InterviewAnswer } from "./answer-delivery.ts";
import type { Context } from "./context.ts";
import { installInbox, installMark, markStamp, message, setError } from "./context.ts";
import { announce } from "./connection.ts";
import { closeTab, focusMain, open, replaceReadProgressTabs } from "./frame.ts";
import { isResult, sameReport } from "../inbox.ts";
import { INBOX_MAIN_SEEN_KEY } from "./saved.ts";
import { viewKey } from "../store.ts";
import { isOrdinaryProgress, reportEntry, reportRefOf, ticketOf } from "./selectors.ts";

type ReportView = View & { kind: "report" };

function reportBody(report: { readonly receivedAt: number; readonly seq?: number }): InboxReportRef {
  return { ...(report.seq === undefined ? {} : { seq: report.seq }), receivedAt: report.receivedAt };
}

/** The one Ticket's mark, as `?mark=1` answers it; an older host answers the whole Inbox, which is read as before. */
type WriteAnswer = { readonly mark: InboxMark | null; readonly asOf: number } | InboxMarks;

/**
 * The mark a handled Report leaves at once, before the core answers: what the row says (`state`, its words, the time)
 * is the Report the person is looking at, so the Inbox never waits on the round trip to look right.
 */
function handledLocally(ctx: Context, view: ReportView, ref: InboxReportRef): InboxMark {
  const mark = ctx.state.inbox.marks[view.ticketId];
  const latest = ticketOf(ctx.state, view)?.latestReport;
  return {
    seen: mark?.seen ?? null,
    aside: mark?.aside ?? [],
    handled: { ...ref, state: latest?.state ?? "ready", text: latest?.text ?? "", at: ctx.now(), how: "read" },
  };
}

async function writeInbox(ctx: Context, ticketId: string, action: string, body: unknown): Promise<boolean> {
  try {
    const answer = await ctx.client.post<WriteAnswer>(`/api/inbox/${encodeURIComponent(ticketId)}/${action}?mark=1`, body);
    // A host that knows the flag answers one mark; an older one answers the whole Inbox, and both are the truth.
    if ("marks" in answer && typeof answer.marks === "object" && answer.marks !== null) installInbox(ctx, answer);
    else if ("mark" in answer) installMark(ctx, ticketId, answer.mark ?? undefined, answer.asOf);
    return true;
  } catch (error) {
    // A write that failed leaves the marks as they were; the row stays where it is and the status line says why.
    setError(ctx, { kind: "ticket", id: ticketId }, message(error));
    return false;
  }
}

/**
 * The Report a send answered, captured when the send started. Opening another Report while Main is busy must not move
 * the reply: this handles the one the person was answering and leaves the offer of a Report opened since.
 */
export function replyHandled(ctx: Context, target: { readonly ticketId: string; readonly report: InboxReportRef }): void {
  const current = ctx.state.replyTarget;
  if (current !== undefined && current.ticketId === target.ticketId && sameReport(current.report, target.report)) ctx.state.replyTarget = undefined;
  void writeInbox(ctx, target.ticketId, "handle", { how: "reply", report: target.report });
}

/**
 * Asks Main to show that exact accepted Report and brings Main into sight, without changing what the body shows. Only
 * a Report with a place in the Ticket's count names its card; one from before the count shows Main alone. From then on
 * a message to Main about it counts as the reply that handles it.
 */
function showReportInMain(ctx: Context, ticketId: string, report: { readonly receivedAt: number; readonly seq?: number }): void {
  ctx.state.reportFocus = report.seq === undefined ? undefined : { ticketId, receivedAt: report.receivedAt, seq: report.seq };
  ctx.state.replyTarget = { ticketId, report: reportBody(report) };
  focusMain(ctx);
  ctx.store.emit("report-focus");
}

export function inboxActions(ctx: Context) {
  const { state } = ctx;
  const markMainQuestionRead = (questionId: string): void => {
    if (state.inboxMainSeen.has(questionId)) return;
    state.inboxMainSeen.add(questionId);
    try {
      ctx.storage.setItem(INBOX_MAIN_SEEN_KEY, JSON.stringify([...state.inboxMainSeen].slice(-200)));
    } catch {
      // Storage is a convenience here: the question card stays answerable even if this browser cannot keep the mark.
    }
    ctx.store.emit("inbox-marks");
  };
  return {
    /**
     * A Main Question Report arrival: open Main, scroll its Question Report card into view and mark the arrival read. The
     * card owns the answer controls, so there is one card per question in Main and no duplicate to answer.
     */
    openMainQuestion(questionId: string): void {
      state.reportFocus = undefined;
      // Answering a Main question is not a reply to an older Ticket Report that was left armed in this Main session.
      state.replyTarget = undefined;
      state.mainQuestionFocus = questionId;
      markMainQuestionRead(questionId);
      focusMain(ctx);
      ctx.store.emit("report-focus");
      if (state.status !== "") announce(ctx, "");
    },

    /** Main drew the focused Main question card: the scroll-and-highlight focus has been used. */
    mainQuestionShown(questionId: string): void {
      if (state.mainQuestionFocus !== questionId) return;
      state.mainQuestionFocus = undefined;
      ctx.store.emit("report-focus");
    },

    /**
     * A Report row: the Report opens as its own document, a body tab named by its place in the Ticket's count. A row
     * from before the count names no document, so it shows Main, where the core admitted the Report.
     */
    openReport(ticketId: string, report: { readonly receivedAt: number; readonly seq?: number }): void {
      if (report.seq !== undefined) {
        open(ctx, { kind: "report", ticketId, seq: report.seq }, "center");
        return;
      }
      showReportInMain(ctx, ticketId, report);
    },

    /** A row from before the count, and the reply tests: Main shows the Report the core admitted, beside the body. */
    showReportInMain: (ticketId: string, report: { readonly receivedAt: number; readonly seq?: number }): void => showReportInMain(ctx, ticketId, report),

    /** The document's `Main 대화로`: Main comes forward where it is, on the Report's arrival. It does not move. */
    openReportInMain(view: ReportView): void {
      const ref = reportRefOf(state, view);
      state.reportFocus = ref === undefined ? undefined : { ticketId: view.ticketId, receivedAt: ref.receivedAt, seq: view.seq };
      focusMain(ctx);
      ctx.store.emit("report-focus");
    },

    /** The document drew its Report: a final Report can now be marked read; interim bodies have no Inbox marks. */
    reportRead(view: View & { kind: "report" }): void {
      if (isOrdinaryProgress(state, view)) {
        state.readProgressTabs.add(viewKey(view));
        replaceReadProgressTabs(ctx, view);
      }
      const report = reportEntry(state, view)?.report;
      if (report && !isResult(report.state)) return;
      const ref = reportRefOf(state, view);
      if (ref !== undefined) void writeInbox(ctx, view.ticketId, "seen", { report: ref });
    },

    /** Main drew the focused Report card: a final Report can now be marked read. */
    reportShown(ticketId: string): void {
      const focus = state.reportFocus;
      if (focus === undefined || focus.ticketId !== ticketId) return;
      state.reportFocus = undefined;
      const body = { report: reportBody(focus) };
      void writeInbox(ctx, ticketId, "seen", body);
    },

    /**
     * v29p's 확인함: a result Report leaves the Inbox quietly, telling neither Main nor the Executor. The check also ends
     * the document it was pressed on: the Report is handled, so its tab closes and Main comes forward, where the work
     * goes on. A write that failed leaves the document open and says why.
     */
    confirmReport(view: ReportView): void {
      const ref = reportRefOf(state, view);
      if (ref === undefined) return;
      if (state.replyTarget?.ticketId === view.ticketId) state.replyTarget = undefined;
      // The Report leaves the Inbox, its tab closes and the next place opens on the key press; the write follows, and a
      // write that fails puts the mark back and says why. Waiting for the round trip first is what made E feel slow.
      const before = state.inbox.marks[view.ticketId];
      const optimistic = handledLocally(ctx, view, ref);
      // The mark is stamped with this Ticket's newest answer, so it replaces that answer and a newer one replaces it.
      const asOf = markStamp(ctx, view.ticketId);
      installMark(ctx, view.ticketId, optimistic, asOf);
      closeTab(ctx, view);
      focusMain(ctx);
      announce(ctx, "확인함 · Main에 보내지 않았습니다");
      void writeInbox(ctx, view.ticketId, "handle", { how: "read", report: ref }).then((ok) => {
        // A newer answer about this Ticket is what the page shows now, so a captured older mark must not land over it.
        if (!ok && state.inbox.marks[view.ticketId] === optimistic) installMark(ctx, view.ticketId, before, asOf);
      });
    },

    /**
     * The answer a Report's document sends from its composer: the picked options, the typed answers and the note go to
     * the Executor with no Main turn. `remaining` names the Report's questions this send leaves open: the Report leaves
     * the Inbox quietly only once none are, since reading a question does not answer it.
     */
    async answerReport(view: ReportView, answers: readonly InterviewAnswer[], clientMessageId: string, remaining: readonly string[], mode?: MessageChoice): Promise<void> {
      await answerInterview(ctx, view.ticketId, answers, clientMessageId, mode);
      const shown = ticketOf(state, view)?.displayId ?? "Ticket";
      if (remaining.length > 0) {
        announce(ctx, `답변 → ${shown} Executor · 남은 질문 ${remaining.length}개`);
        return;
      }
      const ref = reportRefOf(state, view);
      if (ref !== undefined) await writeInbox(ctx, view.ticketId, "handle", { how: "read", report: ref });
      announce(ctx, `답변 → ${shown} Executor · Main에 확인 알림 없음`);
    },

    /** A final Report read at a glance and not really read: make it unread again. */
    unreadReport(ticketId: string): void {
      void writeInbox(ctx, ticketId, "unread", {});
    },

    /** Put an open question away for later, or bring it back to its section. The question stays open either way. */
    setAside(ticketId: string, questionId: string, aside: boolean): void {
      void writeInbox(ctx, ticketId, aside ? "aside" : "unaside", { questionId });
    },
  };
}
