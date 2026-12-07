// The Inbox's own state: which newest Report of a Ticket a person has read, and the Report an Inbox row asked the
// Ticket's conversation to show. A read mark is kept between visits; a focus lasts until the conversation draws it.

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
    /** The person read the newest Report of `ticketId`; the Inbox keeps it read across visits. */
    markReportRead(ticketId: string, receivedAt: number): void {
      if (mark(ticketId, receivedAt)) store.emit("inbox");
    },
    /**
     * An Inbox report row: read its report, ask the Ticket's conversation to show that card, and open the Ticket.
     * Marking first means the row is already read when the list redraws.
     */
    openReport(view: View & { kind: "ticket" }, receivedAt: number): void {
      mark(view.id, receivedAt);
      state.reportFocus = { ticketId: view.id, receivedAt };
      store.emit("inbox");
      open(ctx, view);
    },
    /** The Ticket's conversation drew and marked the report `reportFocus` named; there is nothing left to point at. */
    clearReportFocus(): void {
      if (state.reportFocus === undefined) return;
      state.reportFocus = undefined;
      store.emit("inbox");
    },
  };
}
