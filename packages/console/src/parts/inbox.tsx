// The Inbox pane's rows: the minimal Inbox the owner chose for v24p. A Ticket's session entry lives in the Workspace
// sidebar; this pane holds only what a person must decide - each blocking question of a Ticket that is blocked or
// attention, one 결정 row. No attachments, unread marks or buckets: those wait on the aggregate source (#373).

import { useStore, useTick } from "../lib/hooks.ts";
import { cx } from "../lib/cx.ts";
import { lookOf, sortInFlight } from "../state/model.ts";
import { ago } from "../state/time.ts";
import type { Question, Ticket } from "../state/types.ts";

const AGE_REDRAW_MS = 30_000;

export type InboxRow = { readonly ticket: Ticket; readonly question: Question };

/** Each blocking question of a blocked or attention Ticket, in the list's own order. */
export function inboxRows(tickets: readonly Ticket[]): InboxRow[] {
  const rows: InboxRow[] = [];
  for (const ticket of sortInFlight(tickets)) {
    if (ticket.status !== "blocked" && ticket.status !== "attention") continue;
    for (const question of ticket.questions ?? []) if (question.blocking) rows.push({ ticket, question });
  }
  return rows;
}

export function InboxList() {
  const { state, actions } = useStore("tickets", "view");
  useTick(AGE_REDRAW_MS);
  const now = Date.now();
  const rows = inboxRows(state.tickets);
  if (rows.length === 0) return <div className="inbox-empty px-4 py-2 text-mute">결정을 기다리는 것이 없습니다</div>;
  return (
    <div className="inbox-rows flex min-h-0 flex-col overflow-y-auto py-2">
      {rows.map(({ ticket, question }) => {
        const tone = lookOf(ticket.status).tone;
        return (
          <button
            key={`${ticket.ticketId}:${question.id ?? question.askedAt}`}
            type="button"
            className="inbox-row mx-2 flex min-h-8 min-w-0 flex-col gap-1 rounded-sm px-2 py-1 text-left hover:bg-block phone:min-h-(--target)"
            onClick={() => actions.open({ kind: "ticket", id: ticket.ticketId })}
          >
            <span className="inbox-line flex min-w-0 items-baseline gap-2">
              <span className={cx("inbox-kind flex-none font-mono text-xs leading-auto", tone === "error" ? "text-error" : "text-warn")}>결정</span>
              <span className="inbox-question truncate text-sm text-ink">{question.text ?? "답을 기다리는 질문"}</span>
            </span>
            <span className="inbox-meta flex min-w-0 gap-2 font-mono text-xs leading-auto text-faint">
              <span className="truncate">{ticket.ticketId}</span>
              <span className="tabular-nums">{ago(question.askedAt, now)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
