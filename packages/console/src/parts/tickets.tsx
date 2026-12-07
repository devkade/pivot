import { useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore, useTick } from "../lib/hooks.ts";
import { lookOf, sortInFlight, TICKET_SECTION } from "../state/model.ts";
import { listWords } from "../state/status.ts";
import { ALL, MAIN, sameView } from "../state/store.ts";
import { ago } from "../state/time.ts";
import type { Ticket, View } from "../state/types.ts";

const AGE_REDRAW_MS = 30_000;
const sectionClass = "nav-section mx-4 mt-3 mb-1 font-mono text-xs leading-auto text-mute";

const toneClass: Readonly<Record<string, string>> = {
  working: "text-ink",
  completed: "text-ok",
  failed: "text-error",
  blocked: "text-error",
  attention: "text-warn",
};

type RowProps = {
  readonly view: View;
  readonly current: View;
  readonly open: (view: View) => void;
  readonly label: string;
  readonly status?: string;
  readonly age?: string;
  readonly section?: "finished";
};

function NavItem({ view, current, open, label, status, age, section }: RowProps) {
  const active = sameView(view, current);
  const look = status ? lookOf(status) : undefined;
  return (
    <button
      type="button"
      className={cx("nav-item mx-2 grid min-h-8 grid-cols-[16px_1fr_auto_auto] items-center gap-2 rounded-sm px-2 py-1 text-left transition-[background-color] duration-120 ease-[ease] phone:min-h-(--target)", active ? "active bg-block" : "hover:bg-block")}
      aria-current={active ? "page" : undefined}
      // The name a reader hears: the title, the state in words and the age, not the glyph.
      aria-label={look ? [label, look.word, age].filter(Boolean).join(", ") : undefined}
      data-section={section}
      onClick={() => open(view)}
    >
      <span className={cx("state text-center text-xs", look?.tone, (look && toneClass[look.tone]) ?? "text-mute")}>{look?.icon ?? ""}</span>
      <span className="nav-title truncate text-ink">{label}</span>
      <span className={cx("nav-word text-xs whitespace-nowrap", look?.tone === "blocked" ? "text-error" : "text-mute")}>{look?.word ?? ""}</span>
      <span className="nav-age font-mono text-xs leading-auto text-faint tabular-nums">{age ?? ""}</span>
    </button>
  );
}

/** `mainItem`: whether the list leads with Main, as the phone's overlay does; the desktop's Inbox lists it in its workspace sidebar. */
export function TicketList({ mainItem = true }: { readonly mainItem?: boolean } = {}) {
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
  const tickets = query === "" ? state.tickets : state.tickets.filter((ticket) => `${ticket.title ?? ""} ${ticket.ticketId}`.toLowerCase().includes(query));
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
      label={ticket.title || ticket.ticketId}
      status={ticket.status}
      age={ago(ticket.updatedAt, now)}
      section={section}
    />
  );
  return (
    <nav ref={nav} className="nav-items flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto py-2" aria-label="대화">
      {stale !== undefined && <div className="nav-stale mx-4 mt-2 text-xs text-warn">{stale}</div>}
      {query === "" ? (
        <>
          {mainItem && <NavItem view={MAIN} current={state.view} open={actions.open} label="Main" />}
          <NavItem view={ALL} current={state.view} open={actions.open} label="전체" />
        </>
      ) : tickets.length === 0 ? (
        <div className="nav-empty px-4 py-2 text-mute">일치하는 Ticket이 없습니다</div>
      ) : null}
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
            <span className={cx("chevron inline-block flex-none text-xs leading-auto text-mute transition-transform duration-120 ease-[ease]", open && "open transform-[rotate(90deg)]")}>›</span>
            <span>{`종료 (${count.toLocaleString("ko-KR")})`}</span>
          </button>
          {open && finished.map((ticket) => ticketItem(ticket, "finished"))}
          {open && state.finished.more && (
            <button
              type="button"
              className="nav-more mx-4 my-1 self-start rounded-sm border border-solid border-soft px-2 py-1 text-xs text-mute hover:text-ink"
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
