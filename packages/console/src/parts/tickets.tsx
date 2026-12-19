import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { CHEVRON_CLASS } from "../lib/classes.ts";
import { useStore, useTick } from "../lib/hooks.ts";
import { lookOf, sortInFlight, TICKET_SECTION } from "../state/model.ts";
import { listWords } from "../state/status.ts";
import { sameView } from "../state/store.ts";
import { ago } from "../state/time.ts";
import type { Ticket, View } from "../state/types.ts";

const AGE_REDRAW_MS = 30_000;
// v29p's left sidebar: a band in mono, and rows with a state dot, a title over two lines at most and a mono meta line.
const sectionClass = "nav-section px-2 pt-3 pb-1 font-mono text-xs leading-auto text-faint";

// The dot's colour per tone: work under way is the live one (ok), and a Ticket that finished is quiet (mute), the same
// reading the Inbox's rows use (inbox.tsx, REPORT_DOT).
const DOT: Readonly<Record<string, string>> = {
  working: "bg-ok",
  completed: "bg-mute",
  failed: "bg-error",
  blocked: "bg-error",
  attention: "bg-warn",
};

type RowProps = {
  readonly view: View;
  readonly current: View;
  readonly open: (view: View) => void;
  readonly label: string;
  readonly displayId?: string;
  readonly status?: string;
  readonly age?: string;
  readonly section?: "finished";
};

function NavItem({ view, current, open, label, displayId, status, age, section }: RowProps) {
  const active = sameView(view, current);
  const look = status ? lookOf(status) : undefined;
  return (
    <button
      type="button"
      className={cx("nav-item flex min-h-8 w-full items-start gap-2 rounded-sm px-2 py-1 text-left text-ink phone:min-h-(--target)", active ? "active bg-[var(--selection)]" : "hover:bg-block")}
      aria-current={active ? "page" : undefined}
      // The name a reader hears: the title, the state in words and the age, not the dot.
      aria-label={look ? [label, displayId, look.word, age].filter(Boolean).join(", ") : undefined}
      data-section={section}
      onClick={() => open(view)}
    >
      <span className="flex h-5 flex-none items-center" aria-hidden="true">
        <span className={cx("state size-1.5 rounded-full", look?.tone, (look && DOT[look.tone]) ?? "bg-faint")} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="nav-title line-clamp-2 text-sm leading-5 [overflow-wrap:anywhere]">{label}</span>
        {look ? (
          <span className="nav-meta truncate font-mono text-xs leading-4 text-faint">
            {displayId ? <span className="nav-id">{`${displayId} · `}</span> : null}
            <span className={cx("nav-word", look.tone === "blocked" && "text-error")}>{look.word}</span>
            {age ? <span className="nav-age tabular-nums">{` \u00b7 ${age}`}</span> : null}
          </span>
        ) : null}
      </span>
    </button>
  );
}

/** Every Ticket for v29p's left sidebar: All first, the Tickets in flight, then the finished ones behind 종료. */
export function TicketList() {
  const { state, actions } = useStore("tickets", "view", "sidebar", "query");
  useTick(AGE_REDRAW_MS);
  const nav = useRef<HTMLElement>(null);
  const [focusIndex, setFocusIndex] = useState<number>();
  useLayoutEffect(() => {
    if (focusIndex === undefined) return;
    nav.current?.querySelectorAll<HTMLButtonElement>('[data-section="finished"]')[focusIndex]?.focus();
    setFocusIndex(undefined);
  }, [focusIndex]);

  const now = Date.now();
  // A failed read leaves the list it had; the line says how old it is.
  const stale = listWords(state.ticketsRead, now);
  // A search narrows the list, finished Tickets included and unfolded.
  const query = state.query.trim().toLowerCase();
  const incomplete = state.finished.more || state.ticketsRead.readAt === undefined || state.ticketsRead.failed;
  const tickets = query === "" ? state.tickets : state.tickets.filter((ticket) => `${ticket.title ?? ""} ${ticket.displayId} ${ticket.ticketId}`.toLowerCase().includes(query));
  const inFlight = sortInFlight(tickets.filter((ticket) => (TICKET_SECTION[ticket.status] ?? "inFlight") === "inFlight"));
  const finished = tickets.filter((ticket) => TICKET_SECTION[ticket.status] === "finished");
  const open = state.finishedOpen;
  // The count is the core's, of every finished Ticket, not of the pages read so far.
  const count = Math.max(state.finished.total, finished.length);
  const ticketItem = (ticket: Ticket, section?: "finished") => (
    <NavItem
      key={ticket.ticketId}
      view={{ kind: "ticket", id: ticket.ticketId }}
      current={state.view}
      open={actions.open}
      label={ticket.title || "Ticket work report"}
      displayId={ticket.displayId}
      status={ticket.status}
      age={ago(ticket.updatedAt, now)}
      section={section}
    />
  );
  return (
    <nav ref={nav} className="nav-items flex flex-col gap-0" aria-label="대화">
      {stale !== undefined && <div className="nav-stale px-2 pt-2 text-xs text-warn">{stale}</div>}
      {query !== "" && incomplete && !state.ticketsRead.failed && <div role="status" className="px-2 py-2 text-sm text-mute">Ticket 검색 중…</div>}
      {query !== "" && !incomplete && tickets.length === 0 && <div className="nav-empty px-2 py-2 text-sm text-mute">일치하는 Ticket이 없습니다</div>}
      {inFlight.length > 0 && (
        <>
          <div className={sectionClass}>진행 중</div>
          {inFlight.map((ticket) => ticketItem(ticket))}
        </>
      )}
      {finished.length > 0 && (query !== "" ? (
        <>
          <div className={sectionClass}>종료</div>
          {finished.map((ticket) => ticketItem(ticket))}
        </>
      ) : (
        <>
          <button type="button" className={`${sectionClass} nav-section-toggle flex w-full items-center gap-1 text-left`} aria-expanded={open} onClick={() => actions.setFinishedOpen(!open)}>
            <span className={cx(CHEVRON_CLASS, open && "open transform-[rotate(90deg)]")}>›</span>
            <span>{`종료 (${count.toLocaleString("ko-KR")})`}</span>
          </button>
          {open && finished.map((ticket) => ticketItem(ticket, "finished"))}
          {open && state.finished.more && (
            <button
              type="button"
              className="nav-more mx-2 my-1 self-start rounded-sm border border-solid border-soft px-2 py-1 text-xs text-mute hover:text-ink"
              onClick={async () => {
                await actions.showMoreFinished();
                // Focus the first new row after React commits the read.
                setFocusIndex(finished.length);
              }}
            >
              더 보기
            </button>
          )}
        </>
      ))}
    </nav>
  );
}
