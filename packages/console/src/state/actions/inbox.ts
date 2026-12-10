// The Inbox's writes: opening a Report, handling one, taking it back, making it fresh again, and setting a question
// aside. The marks live in the core (GET/POST /api/inbox), so every browser reads one list; the actions only send the
// action and take the answer. A Report row opens that Report as its own document; Main still holds the card the core
// admitted, and the document can show it there.

import type { InboxMarks, InboxReportRef, View } from "../types.ts";
import type { Context } from "./context.ts";
import { message, setError } from "./context.ts";
import { announce } from "./connection.ts";
import { open, showMain } from "./frame.ts";
import { sameReport } from "../inbox.ts";
import { MAIN } from "../store.ts";
import { reportRefOf } from "./selectors.ts";

function reportBody(report: { readonly receivedAt: number; readonly seq?: number }): InboxReportRef {
  return { ...(report.seq === undefined ? {} : { seq: report.seq }), receivedAt: report.receivedAt };
}

async function writeInbox(ctx: Context, ticketId: string, action: string, body: unknown): Promise<boolean> {
  try {
    ctx.state.inbox = await ctx.client.post<InboxMarks>(`/api/inbox/${encodeURIComponent(ticketId)}/${action}`, body);
    ctx.state.inboxRead = { failed: false, readAt: ctx.now() };
    ctx.store.emit("inbox-marks");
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
  showMain(ctx);
  ctx.store.emit("report-focus");
}

export function inboxActions(ctx: Context) {
  const { state } = ctx;
  return {
    /**
     * A Report row: the Report opens as its own document, a body tab named by its place in the Ticket's count. A row
     * from before the count names no document, so it shows Main, where the core admitted the Report.
     */
    openReport(ticketId: string, report: { readonly receivedAt: number; readonly seq?: number }): void {
      if (report.seq !== undefined) {
        open(ctx, { kind: "report", ticketId, seq: report.seq });
        return;
      }
      showReportInMain(ctx, ticketId, report);
      open(ctx, MAIN);
    },

    /**
     * The document's 'Main 대화로', and a row from before the count: Main shows the card the core admitted, beside the
     * document that stays open on the desktop (the phone opens Main to show it).
     */
    showReportInMain: (ticketId: string, report: { readonly receivedAt: number; readonly seq?: number }): void => showReportInMain(ctx, ticketId, report),

    /** The document drew its Report: it is read now, and a progress one is handled by that alone. */
    reportRead(view: View & { kind: "report" }): void {
      const ref = reportRefOf(state, view);
      if (ref !== undefined) void writeInbox(ctx, view.ticketId, "seen", { report: ref });
    },

    /** Main drew the focused Report card: the Report is read now, and a progress one is handled by that alone. */
    reportShown(ticketId: string): void {
      const focus = state.reportFocus;
      if (focus === undefined || focus.ticketId !== ticketId) return;
      state.reportFocus = undefined;
      const body = { report: reportBody(focus) };
      void writeInbox(ctx, ticketId, "seen", body);
    },

    /** The 처리 action on a result Report, and the reply that handles one, both land here. */
    handleReport(ticketId: string, report?: InboxReportRef, how: "explicit" | "reply" = "explicit"): void {
      // Handling the Report the person opened ends its offer to answer it, whichever action handled it.
      if (state.replyTarget?.ticketId === ticketId) state.replyTarget = undefined;
      void writeInbox(ctx, ticketId, "handle", { how, ...(report === undefined ? {} : { report }) }).then((ok) => ok && announce(ctx, "보고를 처리했습니다"));
    },

    /** Undo from the 처리됨 band: the Report comes back to 새 도착, read. */
    unhandleReport(ticketId: string): void {
      void writeInbox(ctx, ticketId, "unhandle", {}).then((ok) => ok && announce(ctx, "처리를 되돌렸습니다"));
    },

    /** A Report read at a glance and not really read: bold again, and a progress one returns to the list. */
    unreadReport(ticketId: string): void {
      void writeInbox(ctx, ticketId, "unread", {});
    },

    /** Put an open question away for later, or bring it back to its section. The question stays open either way. */
    setAside(ticketId: string, questionId: string, aside: boolean): void {
      void writeInbox(ctx, ticketId, aside ? "aside" : "unaside", { questionId });
    },
  };
}
