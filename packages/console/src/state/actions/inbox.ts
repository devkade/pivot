// The Inbox's writes: opening a Report, handling one, taking it back, making it fresh again, and setting a question
// aside. The marks live in the core (GET/POST /api/inbox), so every browser reads one list; the actions only send the
// action and take the answer. A Report row still opens Main on the card the core admitted, as it always has.

import type { InboxMarks, InboxReportRef, View } from "../types.ts";
import type { Context } from "./context.ts";
import { message, setError } from "./context.ts";
import { announce } from "./connection.ts";
import { open } from "./frame.ts";
import { sameReport } from "../inbox.ts";
import { MAIN } from "../store.ts";
import { refreshInbox } from "./lists.ts";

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

export function inboxActions(ctx: Context) {
  const { state, store } = ctx;
  return {
    /** The Inbox's two views: the open list, and the handled Reports kept newest first. */
    setHandledOpen(handledOpen: boolean): void {
      state.handledOpen = handledOpen;
      store.emit("inbox-marks");
      // Opened now: read the marks again, so a Report handled on another device is already there.
      if (handledOpen) void refreshInbox(ctx);
    },

    /**
     * A Report row: ask Main to show that exact accepted Report and open Main, where the core admitted it. Only a row
     * with a place in the Ticket's count names its card; a row from before the count opens Main alone. The row is not
     * read yet: `reportShown` marks it once that card is actually drawn. From then on a message to Main about it counts
     * as the reply that handles it.
     */
    openReport(view: View & { kind: "ticket" }, report: { readonly receivedAt: number; readonly seq?: number }): void {
      const ref = reportBody(report);
      state.reportFocus = report.seq === undefined ? undefined : { ticketId: view.id, receivedAt: report.receivedAt, seq: report.seq };
      state.replyTarget = { ticketId: view.id, report: ref };
      // Open first: Main may be folded, and its transcript has to be on screen before the card can be shown and read.
      open(ctx, MAIN);
      store.emit("inbox");
    },

    /** Main drew the focused Report card: the Report is read now, and a progress one is handled by that alone. */
    reportShown(ticketId: string): void {
      const focus = state.reportFocus;
      if (focus === undefined || focus.ticketId !== ticketId) return;
      state.reportFocus = undefined;
      const body = { report: reportBody(focus) };
      void writeInbox(ctx, ticketId, "seen", body);
    },

    /** The 처리 action on a result row, and the reply that handles one, both land here. */
    handleReport(ticketId: string, report?: InboxReportRef, how: "explicit" | "reply" = "explicit"): void {
      // Handling the Report the person opened ends its offer to answer it, whichever action handled it.
      if (state.replyTarget?.ticketId === ticketId) state.replyTarget = undefined;
      void writeInbox(ctx, ticketId, "handle", { how, ...(report === undefined ? {} : { report }) }).then((ok) => ok && announce(ctx, "보고를 처리했습니다"));
    },

    /** Undo from the 처리됨 view: the Report comes back to 보고, read. */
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
