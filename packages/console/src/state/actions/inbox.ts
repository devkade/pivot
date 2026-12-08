// The Inbox's own state: which newest Report of a Ticket a person has read, and the Report an Inbox row asked a
// conversation to show. A Report is admitted to Main (the core's root conversation), not to the Ticket's Executor
// transcript, so that is where the row opens it. A read mark is kept between visits; the focus lasts until the card
// is drawn, and only then is the report read.

import { MAIN } from "../store.ts";
import type { View } from "../types.ts";
import type { Context } from "./context.ts";
import { open } from "./frame.ts";
import { INBOX_READ_KEY } from "./saved.ts";

function writeRead({ state, storage }: Context): void {
  storage.setItem(INBOX_READ_KEY, JSON.stringify(Object.fromEntries(state.inboxRead)));
}

export function inboxActions(ctx: Context) {
  const { state, store } = ctx;
  // A mark never moves back: an older report opened after a newer one leaves the newer one read.
  const mark = (ticketId: string, receivedAt: number): boolean => {
    if (!(receivedAt > 0) || (state.inboxRead.get(ticketId) ?? 0) >= receivedAt) return false;
    state.inboxRead.set(ticketId, receivedAt);
    writeRead(ctx);
    return true;
  };
  return {
    /**
     * An Inbox report row: ask Main to show that exact accepted Report and open Main, where the core admitted it. The
     * row is not read yet: `reportShown` marks it once that card is actually drawn.
     */
    openReport(view: View & { kind: "ticket" }, report: { readonly receivedAt: number; readonly seq?: number }): void {
      state.reportFocus = { ticketId: view.id, receivedAt: report.receivedAt, ...(report.seq === undefined ? {} : { seq: report.seq }) };
      // Open first: Main may be folded, and its transcript has to be on screen before the card can be shown and read.
      open(ctx, MAIN);
      store.emit("inbox");
    },
    /** Main drew the focused Report card: now the report is read, and the row moves under 읽은 보고. */
    reportShown(ticketId: string): void {
      const focus = state.reportFocus;
      if (focus === undefined || focus.ticketId !== ticketId) return;
      mark(ticketId, focus.receivedAt);
      state.reportFocus = undefined;
      store.emit("inbox");
    },
  };
}
