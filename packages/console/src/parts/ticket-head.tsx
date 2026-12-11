import { useLayoutEffect, useRef, useState } from "react";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { SUMMARY_CLASS } from "../lib/classes.ts";
import { entriesOfView, ticketOf } from "../state/actions/index.ts";
import { formatCost, thinkingLabel, TICKET_SECTION } from "../state/model.ts";
import { type EndedSummary, endedSummary, readKey } from "../state/outcome.ts";
import { sameView, viewKey } from "../state/store.ts";
import { ago } from "../state/time.ts";
import { stateLabel } from "../state/tools.ts";
import type { View } from "../state/types.ts";
import { Markdown } from "./markdown.tsx";

const dateTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short" });
const stopButton = "min-h-(--target) shrink-0 rounded-sm border border-solid border-soft px-2 text-xs text-ink disabled:opacity-60";

type TicketOf = Extract<View, { kind: "ticket" }>;

function factsOf(shown: EndedSummary) {
  const parts = [`${ago(shown.endedAt, Date.now())} 종료`];
  if (shown.ranFor !== undefined) parts.push(`${shown.ranFor} 실행`);
  parts.push(`Assignment ${shown.assignments}개`, `${formatCost(shown.cost)}${shown.partial ? " 이상" : ""}`);
  return parts.join(" · ");
}

function useTicketReads(view: View) {
  const { store, actions, state } = useStore("view", "tickets", ["ticket", view.kind === "ticket" ? view.id : ""], ["conversation", viewKey(view)]);
  const id = view.kind === "ticket" ? view.id : undefined;
  const viewVersion = store.version("view");
  const ticket = ticketOf(state, view);
  const read = id === undefined ? undefined : state.ticketViews.get(id);
  const readTicket = read !== undefined && !("error" in read) ? read : undefined;
  const error = read !== undefined && "error" in read ? read.error : undefined;
  const finished = ticket !== undefined && TICKET_SECTION[ticket.status] === "finished";
  const wanted = finished ? readKey(ticket) : undefined;
  const loaded = readKey(readTicket);
  const requested = useRef<string>(undefined);

  // A Ticket past the list's page is read on its own when opened, and again each time the list is read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: A view emit reads an uncached off-list Ticket even when its id is unchanged.
  useLayoutEffect(() => {
    if (id !== undefined && !store.state.ticketViews.has(id) && !store.state.tickets.some((each) => each.ticketId === id)) {
      void actions.loadTicket({ kind: "ticket", id });
    }
  }, [actions, store, id, viewVersion]);
  useStoreEvent("tickets", () => {
    if (id !== undefined && !state.tickets.some((each) => each.ticketId === id)) void actions.loadTicket({ kind: "ticket", id });
  });

  // A resume, a stop or newer activity can invalidate a summary read. Ask for each wanted key only once.
  useLayoutEffect(() => {
    if (id !== undefined && wanted !== undefined && wanted !== requested.current && wanted !== loaded) {
      requested.current = wanted;
      void actions.loadTicket({ kind: "ticket", id });
    }
  }, [actions, id, wanted, loaded]);

  // The cost follows the answers as they load or arrive.
  const shown = finished && error === undefined ? endedSummary(readTicket, entriesOfView(state, view), state.conversations.get(viewKey(view))?.exhausted === true) : undefined;
  return { actions, ticket, finished, error, shown };
}

export function TicketSummary({ finished, error, shown, word }: { readonly finished: boolean; readonly error?: string; readonly shown?: EndedSummary; readonly word?: string }) {
  // The old head left hidden summary contents alone until it had another summary to show.
  const last = useRef({ outcome: "", outcomeHidden: false, evidence: "", evidenceHidden: false });
  const outcome = finished && error !== undefined
    ? `요약을 불러오지 못했습니다: ${error}`
    : shown === undefined ? undefined : (shown.text ?? (shown.resumes ? "" : "중지된 Ticket입니다. 다시 열리지 않습니다."));
  const contents = outcome === undefined
    ? last.current
    : { outcome, outcomeHidden: outcome === "", evidence: shown === undefined ? last.current.evidence : (shown.evidence ?? ""), evidenceHidden: shown?.evidence === undefined };
  useLayoutEffect(() => {
    last.current = contents;
  }, [contents]);
  const title = shown === undefined ? undefined : `${dateTime.format(new Date(shown.endedAt))} 종료${shown.partial ? " · 비용은 불러온 기록만 더한 값입니다" : ""}`;
  const state = shown?.word ?? word;
  return (
    <div className="ticket-summary flex flex-col gap-2 pt-4 pb-1" data-row-key="ticket-summary" hidden={!finished || (shown === undefined && error === undefined)}>
      <div className="ticket-summary-line flex flex-wrap items-center gap-2">
        <span className="chip ticket-status rounded-sm border border-solid border-soft bg-paper px-2 font-mono text-xs leading-auto text-mute" hidden={state === undefined}>
          {state ?? ""}
        </span>
        <span className="ticket-facts min-w-0 [overflow-wrap:anywhere] font-mono text-xs leading-auto text-mute" hidden={shown === undefined} title={title}>
          {shown === undefined ? "" : factsOf(shown)}
        </span>
      </div>
      <div className="ticket-outcome prose m-0 leading-[1.6] [word-break:break-word] text-ink" hidden={contents.outcomeHidden}>
        <Markdown text={contents.outcome} cacheKey={`ticket-outcome:${shown?.endedAt ?? 0}:${contents.outcome.length}`} />
      </div>
      <details className="ticket-evidence" hidden={contents.evidenceHidden}>
        <summary className={SUMMARY_CLASS}>근거</summary>
        <pre className="code m-0 max-h-40 overflow-auto rounded-sm bg-page px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word] whitespace-pre-wrap">{contents.evidence}</pre>
      </details>
    </div>
  );
}

/** An ended Ticket's summary, drawn after the last entry of its transcript (#422): the head above is for one in flight. */
export function TicketTail({ view }: { readonly view: View }) {
  const { ticket, finished, error, shown } = useTicketReads(view);
  return <TicketSummary finished={finished} error={error} shown={shown} word={ticket === undefined ? undefined : stateLabel(ticket.status)} />;
}

export function TicketHead({ view }: { readonly view: View }) {
  const { actions, state } = useStore("view", "tickets", ["ticket", view.kind === "ticket" ? view.id : ""]);
  const ticket = ticketOf(state, view);
  const finished = ticket !== undefined && TICKET_SECTION[ticket.status] === "finished";
  const stoppable = view.kind === "ticket" && ticket !== undefined && TICKET_SECTION[ticket.status] === "inFlight";
  // Another view, or the Ticket ending, takes the question away. Stopped Tickets never resume.
  const [asking, setAsking] = useState<TicketOf>();
  const [stopping, setStopping] = useState(false);
  const askingHere = stoppable && sameView(asking, view);
  if (asking !== undefined && !askingHere) setAsking(undefined);
  const stop = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"stop" | "cancel">(undefined);
  useLayoutEffect(() => {
    if (focusNext.current === "stop") stop.current?.focus();
    if (focusNext.current === "cancel") cancel.current?.focus();
    focusNext.current = undefined;
  });

  return (
    <div className="ticket-head flex flex-none flex-wrap items-center gap-2 border-b border-solid border-hair bg-chrome px-3 py-1 desktop:px-6" hidden={view.kind !== "ticket" || finished}>
      <span className="chip ticket-status rounded-sm border border-solid border-soft bg-paper px-2 font-mono text-xs leading-auto text-mute" hidden={ticket === undefined}>
        {ticket === undefined ? "" : stateLabel(ticket.status)}
      </span>
      {ticket?.model !== undefined && <span className="ticket-model font-mono text-xs text-mute">{ticket.model.provider}/{ticket.model.model}</span>}
      {ticket?.thinkingLevel !== undefined && <span className="ticket-thinking font-mono text-xs text-mute">사고 수준 {thinkingLabel(ticket.thinkingLevel)}</span>}
      <button
        ref={stop}
        type="button"
        className={`ticket-stop ${stopButton}`}
        title="이 Ticket의 Executor를 멈추고 Ticket을 끝냅니다"
        hidden={!stoppable || askingHere}
        disabled={stopping}
        onClick={() => {
          if (view.kind !== "ticket") return;
          focusNext.current = "cancel";
          setAsking(view);
        }}
      >
        중지
      </button>
      {/* biome-ignore lint/a11y/useSemanticElements: Keep the legacy group and its existing flex layout. */}
      <div className="ticket-stop-ask flex flex-wrap items-center gap-2" role="group" aria-label="Ticket 중지 확인" hidden={!askingHere}>
        <span className="ticket-stop-why text-xs text-ink">중지한 Ticket은 다시 열리지 않습니다.</span>
        <button
          type="button"
          className={`ticket-stop-confirm ${stopButton}`}
          disabled={stopping}
          onClick={async () => {
            if (asking === undefined) return;
            setStopping(true);
            await actions.stopTicket(asking);
            setStopping(false);
            setAsking(undefined);
          }}
        >
          중지
        </button>
        <button
          ref={cancel}
          type="button"
          className={`ticket-stop-cancel ${stopButton}`}
          disabled={stopping}
          onClick={() => {
            focusNext.current = "stop";
            setAsking(undefined);
          }}
        >
          취소
        </button>
      </div>
    </div>
  );
}
