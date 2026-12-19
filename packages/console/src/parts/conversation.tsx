// A conversation's rows, load older, working line, and jump to newest. The shell supplies the view and the box.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useConsole } from "../lib/console.tsx";
import { cx } from "../lib/cx.ts";
import { type TopicSpec, useStore, useStoreEvent } from "../lib/hooks.ts";
import { type Actions, cardsFor, conversationsOf, entriesOfView, overridesFor, partialsOfView } from "../state/actions/index.ts";
import { buildRows, rowHolding } from "../state/rows.ts";
import { reportEntryOf } from "../state/inbox.ts";
import { openTickets, type ReportRef, type State, viewKey } from "../state/store.ts";
import type { ScrollPosition, TicketFile, View } from "../state/types.ts";
import { placeEchoes } from "./echo.tsx";
import { RowList, StreamingRow } from "./transcript.tsx";
import { WorkingIndicator } from "./working.tsx";
import { TicketTail } from "./ticket-head.tsx";
import { LiveViews } from "./surface.tsx";
import { MarkdownFiles, mainFiles, ticketFiles } from "./markdown.tsx";

const NEAR_BOTTOM_PX = 80;
const MONO = "font-mono text-xs leading-auto";
const PLACEHOLDER = cx("placeholder px-1 py-7 text-center", MONO);

function Placeholder({ state, view }: { state: State; view: View }) {
  if (view.kind === "all") {
    return <div className={cx(PLACEHOLDER, "text-mute")}>{openTickets(state.tickets).length === 0 ? "진행 중인 Ticket이 없습니다" : "아직 대화 기록이 없습니다"}</div>;
  }
  const conversation = state.conversations.get(viewKey(view));
  if (conversation?.error !== undefined) {
    return (
      <div className={cx(PLACEHOLDER, "placeholder-error text-error")}>
        <div>{`대화를 불러오지 못했습니다: ${conversation.error}`}</div>
        <div className="placeholder-note mt-1 text-mute">다시 시도하는 중…</div>
      </div>
    );
  }
  // A Ticket's Executor conversation is created on its first message; its absence is not an error.
  const text = conversation?.loaded ? "아직 대화 기록이 없습니다" : view.kind === "ticket" ? "아직 Executor 대화가 없습니다" : "불러오는 중…";
  return <div className={cx(PLACEHOLDER, "text-mute")}>{text}</div>;
}

function atBottom(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
}

/** First row whose bottom is below the scroller's top, and how far its top sits from that edge. */
function anchorOf(scroller: HTMLElement, rows: HTMLElement): ScrollPosition {
  if (!atBottom(scroller)) {
    const top = scroller.getBoundingClientRect().top;
    for (const row of rows.children) {
      const box = row.getBoundingClientRect();
      if (box.bottom <= top) continue;
      const anchor = row.getAttribute("data-row-key");
      if (anchor !== null) return { anchor, offset: box.top - top };
      break;
    }
  }
  return { bottom: true };
}

function restore(scroller: HTMLElement, rows: HTMLElement, saved: ScrollPosition | undefined) {
  if (saved && "anchor" in saved) {
    const row = rows.querySelector(rowSelector(saved.anchor));
    // A summary that ended since the place was saved is not drawn: there is no box to put back, so the end stands.
    if (row && row.getClientRects().length > 0) {
      scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - saved.offset;
      return;
    }
  }
  scroller.scrollTop = scroller.scrollHeight;
}

/** The least height a column needs before a saved reading place means anything: one row, short of a whole one. */
const ROW_MIN_HEIGHT = 8;

const rowSelector = (key: string): string => `[data-row-key="${CSS.escape(key)}"]`;
/** A Report inside its Ticket's group: the group carries its first Report's row key, so the item says its own. */
const reportSelector = (key: string): string => `[data-report-key="${CSS.escape(key)}"]`;

/**
 * What a Report's body reads besides its entry, for Main's rows and for a Report's document: one stable reader for
 * every file picture (the picture fetches on mount, and a new function each render would refetch), and the Ticket's
 * open questions. An Interview draws a question the Ticket no longer lists as answered, including after a reload; a
 * Ticket this page holds no record of is unknown, not closed, so the Interview keeps its controls and the route decides.
 */
export function useReportReaders(actions: Actions, state: State) {
  const readFile = useCallback(
    (ticketId: string, path: string) => actions.request<TicketFile>(`/api/tickets/${encodeURIComponent(ticketId)}/file?path=${encodeURIComponent(path)}`),
    [actions],
  );
  // The Ticket as the list holds it, or as it was read on its own: an older Ticket opened by a link is still that Ticket.
  const record = useCallback((ticketId: string | undefined) => {
    if (ticketId === undefined) return undefined;
    const view = state.ticketViews.get(ticketId);
    return state.tickets.find((each) => each.ticketId === ticketId) ?? (view !== undefined && !("error" in view) ? view : undefined);
  }, [state.tickets, state.ticketViews]);
  const openQuestions = useCallback(
    (ticketId: string | undefined): readonly string[] | undefined => record(ticketId)?.questions?.map((question) => question.id).filter((id): id is string => typeof id === "string"),
    [record],
  );
  // A Report from before Interviews carries no surface of its own: its question is the Ticket's record of it, tied to the
  // Report's place in the count.
  const ticketQuestions = useCallback((ticketId: string | undefined) => record(ticketId)?.questions, [record]);
  return { readFile, openQuestions, ticketQuestions };
}

export function Conversation({ view }: { view: View }) {
  const key = viewKey(view);
  return (
    <div className="conv @container relative flex min-h-0 flex-1 flex-col" data-view={key}>
      {/* A view switch unmounts the old scroller so its layout cleanup sees the old rows, before React removes them. */}
      <Transcript key={key} view={view} />
    </div>
  );
}

// Memoised: its layout effect moves the reading position, which only a change of its own (an entry, a fold) may do,
// not the shell around it re-rendering (hiding Main re-renders the frame, and Main's line must stay where it was read).
const Transcript = memo(function Transcript({ view }: { view: View }) {
  const { store } = useConsole();
  const key = viewKey(view);
  const conversations = conversationsOf(store.state, view).map(viewKey);
  const specs = conversations.map((name): TopicSpec => ["conversation", name]);
  // A Ticket's own view read (its ended summary) can land after its entries: a transcript at its bottom follows the
  // summary it gained (#422).
  const { actions, state } = useStore("access", "tickets", "inbox-marks", "inbox", "report-focus", ["rows", key], ["echo", key], ["ticket", view.kind === "ticket" ? view.id : ""], ...specs);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLButtonElement>(null);
  const atBottomRef = useRef(true);
  const keepRow = useRef<{ key: string; top: number }>(undefined);
  const restored = useRef(false);
  // The anchor last measured while visible, with the offset and width it was measured at.
  const reading = useRef<{ position: ScrollPosition; scrollTop: number; width: number }>({ position: { bottom: true }, scrollTop: 0, width: 0 });
  // The focused Report whose history is being read back; one walk at a time, and it stops when the focus changes.
  const reportPaging = useRef<ReportRef | string | undefined>(undefined);
  // This subtree lives for exactly one view key; don't re-watch on a new object for the same view.
  const mountedView = useRef(view).current;
  const { readFile, openQuestions, ticketQuestions } = useReportReaders(actions, state);
  const readMarkdownFile = useCallback((path: string) => actions.request<TicketFile>(`/api/main/file?path=${encodeURIComponent(path)}`), [actions]);
  // Main's view links only absolute paths under the instance's ticket root; a Ticket's own view links its relative paths
  // too, read inside that Ticket's folder.
  const ticketId = view.kind === "ticket" ? view.id : undefined;
  const workRoot = state.access?.workRoot;
  const markdownFiles = useMemo(
    () => (ticketId === undefined ? mainFiles(readMarkdownFile, workRoot) : ticketFiles((path) => readFile(ticketId, path), { ticketId, workRoot })),
    [ticketId, readFile, readMarkdownFile, workRoot],
  );

  function updateBottom(scroller: HTMLElement) {
    // A hidden region has no height: it is at no position, so what it last knew stands.
    if (scroller.clientHeight === 0) return;
    atBottomRef.current = atBottom(scroller);
    if (rowsRef.current) reading.current = { position: anchorOf(scroller, rowsRef.current), scrollTop: scroller.scrollTop, width: scroller.clientWidth };
    if (bottomRef.current) bottomRef.current.hidden = atBottomRef.current;
  }

  function jumpToBottom() {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
    updateBottom(scroller);
  }

  // An Inbox report row names one accepted Report, which the core admitted to Main: bring its card into view and mark
  // it, then tell the Inbox the report is read. The card may sit before Main's loaded window, so older pages are read
  // until it arrives; a card the page does not hold yet is retried on the next draw rather than dropped.
  function focusReport(rows: HTMLElement) {
    const focus = state.reportFocus;
    // Without a place in the count there is no card to find: the row only opened Main.
    if (focus === undefined || focus.seq === undefined || view.kind !== "main") return;
    const entry = reportEntryOf(entriesOfView(state, view), focus);
    if (entry === undefined) {
      void readBackToReport(focus);
      return;
    }
    // A Report now lives inside its Ticket's group, which starts shut: the card it names does not exist yet, so the
    // group is opened first and the draw that follows finds it. Opening is idempotent, because Main's tab and Main's
    // sidebar can both be on screen and both run this pass. The group is remembered as any other fold.
    const holder = rowHolding(built.rows, entry.id);
    const group = holder?.kind === "report-group" ? holder : undefined;
    if (group !== undefined && (overrides.get(group.key ?? group.id) ?? "folded") === "folded") {
      actions.openRow(view, group.key ?? group.id);
      return;
    }
    // A group carries its first Report's row key too, so the card's own line would answer first: a Report inside one is
    // found by its own attribute, and the one drawn for it is the one its place in the count names (a repeat is dropped).
    const item = group?.reports?.find((report) => report.reportSeq === focus.seq && report.reportTicketId === focus.ticketId);
    const key = item?.key ?? entry.id;
    const card = rows.querySelector<HTMLElement>(group === undefined ? rowSelector(key) : reportSelector(key));
    // A hidden transcript draws nothing: the report is not read until its card is actually on screen.
    if (card === null || rows.clientHeight === 0) return;
    card.scrollIntoView({ block: "center" });
    card.setAttribute("data-report-focus", "1");
    setTimeout(() => card.removeAttribute("data-report-focus"), 2_000);
    actions.reportShown(focus.ticketId);
  }

  /** Scrolls one Main Question Report card into view once the Inbox asked for it, then clears the focus. */
  function focusMainQuestion(rows: HTMLElement) {
    const id = state.mainQuestionFocus;
    if (id === undefined || view.kind !== "main") return;
    const card = rows.querySelector<HTMLElement>(`[data-main-question="${CSS.escape(id)}"]`);
    if (card === null) void readBackToReport(id);
    if (card === null || rows.clientHeight === 0) return;
    card.scrollIntoView({ block: "center" });
    card.setAttribute("data-report-focus", "1");
    setTimeout(() => card.removeAttribute("data-report-focus"), 2_000);
    actions.mainQuestionShown(id);
  }

  /** Reads Main's history back page by page until the focused Report is in it; the draw that follows shows its card. */
  async function readBackToReport(focus: ReportRef | string): Promise<void> {
    if (reportPaging.current === focus) return;
    reportPaging.current = focus;
    try {
      if (typeof focus === "string") {
        await actions.readMainBack(() => entriesOfView(state, view).some(entry => entry.question?.event === "asked" && entry.question.id === focus), () => state.mainQuestionFocus === focus);
      } else await actions.readMainBack(() => reportEntryOf(entriesOfView(state, view), focus) !== undefined, () => state.reportFocus === focus);
    } catch {
      // The transcript shows its own load state; another draw retries the page.
    } finally {
      if (reportPaging.current === focus) reportPaging.current = undefined;
    }
  }

  useStoreEvent("snapshot", () => {
    const scroller = scrollerRef.current;
    const rows = rowsRef.current;
    if (scroller && rows && scroller.clientHeight > 0) actions.rememberScroll(mountedView, anchorOf(scroller, rows));
  });
  useStoreEvent("sent", (sentKey) => {
    if (sentKey !== undefined && (sentKey === key || conversations.includes(sentKey))) jumpToBottom();
  });
  useEffect(() => actions.watch(mountedView), [actions, mountedView]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: This subtree lives for one view key, so `key` and `store` are fixed for it, and `updateBottom` and `restore` read only refs and their arguments.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const rows = rowsRef.current;
    if (!scroller || !rows) return;
    // A transcript mounted hidden (a closed drawer) has no height to restore into: it restores, or follows the tail,
    // the first time it is laid out. A scroll made just before it was hidden was never measured, so it stands as it is.
    // A new width rewraps the rows above, so the line being read is put back in place.
    const observer = new ResizeObserver(() => {
      if (scroller.clientHeight < ROW_MIN_HEIGHT) return;
      const { position, scrollTop, width } = reading.current;
      const unmeasured = scroller.clientWidth === width && scroller.scrollTop !== scrollTop;
      if (!restored.current) {
        // On a fresh document the rows arrive after the first measurement. Let place() wait for them.
        if (store.state.scroll.has(key) && scroller.scrollHeight <= scroller.clientHeight) return;
        restored.current = true;
        const saved = store.state.scroll.get(key);
        store.state.scroll.delete(key);
        restore(scroller, rows, saved);
      } else if (atBottomRef.current && !unmeasured) scroller.scrollTop = scroller.scrollHeight;
      else if (scroller.clientWidth !== width) restore(scroller, rows, position);
      updateBottom(scroller);
    });
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      // The last visible anchor stands, since by cleanup the shell may be detached or laid out at a new width. Only a
      // scroll at the measured width whose event has not fired yet is measured now.
      const { scrollTop, width } = reading.current;
      const pending = scroller.clientHeight > 0 && scroller.clientWidth === width && scroller.scrollTop !== scrollTop;
      actions.rememberScroll(mountedView, pending ? anchorOf(scroller, rows) : reading.current.position);
      restored.current = false;
    };
  }, [actions, mountedView]);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const rows = rowsRef.current;
    if (!scroller || !rows) return;
    let frame: number | undefined;
    let waited = 0;
    const place = () => {
      // A column that cannot hold a row, or holds nothing to scroll yet, cannot take a place: the saved position would
      // clamp to the top and be given up. A shell that has just mounted can be one — the phone fits its frame after its
      // children draw — so the place waits for a frame with room to scroll in, and gives up after two seconds.
      const room = scroller.clientHeight >= ROW_MIN_HEIGHT && scroller.scrollHeight > scroller.clientHeight;
      if (!room && waited < 120) {
        // A column with nothing to scroll cannot take a place, but a Report the person asked to see still comes into
        // view: a transcript shorter than its column never gets that room, so waiting for it dropped the focus for good.
        focusReport(rows);
        focusMainQuestion(rows);
        waited += 1;
        frame = requestAnimationFrame(place);
        return;
      }
      if (!restored.current) {
        restored.current = true;
        const saved = state.scroll.get(key);
        state.scroll.delete(key);
        restore(scroller, rows, saved);
      } else {
        const keep = keepRow.current;
        keepRow.current = undefined;
        const row = keep && rows.querySelector(rowSelector(keep.key));
        if (keep && row) scroller.scrollTop += row.getBoundingClientRect().top - keep.top;
        else if (atBottomRef.current) scroller.scrollTop = scroller.scrollHeight;
      }
      focusReport(rows);
      focusMainQuestion(rows);
      updateBottom(scroller);
    };
    place();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  });

  function toggleRow(rowKey: string, role: string | undefined, kind: "steps" | "thought" | "report-group") {
    const row = rowsRef.current?.querySelector(rowSelector(rowKey));
    keepRow.current = row ? { key: rowKey, top: row.getBoundingClientRect().top } : undefined;
    actions.toggleRow(view, rowKey, role, kind);
  }

  const built = buildRows(entriesOfView(state, view), { groups: view.kind === "main" });
  const overrides = overridesFor(state, view);
  const partials = partialsOfView(state, view);
  const echoes = placeEchoes(view, state.echoes.get(key), built.rows.map((row) => row.key));
  const ticket = view.kind === "ticket" ? state.tickets.find((item) => item.ticketId === view.id) : undefined;
  const hideOlder = view.kind === "all" || state.conversations.get(key)?.exhausted === true;
  // Who answers here, as each turn's head names it: Main, or the Ticket's Executor.
  const speaker = view.kind === "main" ? { name: "Main", kind: "main" as const } : { name: view.kind === "ticket" ? `${ticket?.displayId ?? "Ticket"} Executor` : "Executor", kind: "executor" as const };
  return (
    <>
      <div className="conv-scroller flex-1 overflow-y-auto" ref={scrollerRef} onScroll={(event) => updateBottom(event.currentTarget)}>
        <div className="conv-column ml-[calc((100cqw-min(--spacing(184),100cqw-24px))/2)] flex w-[min(--spacing(184),100cqw-24px)] flex-col gap-4 pt-5 pb-10">
          <button type="button" className={cx("conv-older self-center rounded-sm border border-soft px-3 text-mute [&:hover]:text-ink", MONO)} hidden={hideOlder} onClick={() => void actions.loadOlder(view)}>이전 기록 불러오기</button>
          {/* Prose gets air; machine rows sit tight. Only the newest row fades in. */}
          <div className="conv-rows flex flex-col gap-1 [&>.row.user]:mx-0 [&>.row.user]:mt-4 [&>.row.user]:mb-0 [&>.row.assistant]:mx-0 [&>.row.assistant]:mt-4 [&>.row.assistant]:mb-0 [&>.row.report]:mx-0 [&>.row.report]:my-4 [&>.quiet.divider]:mx-0 [&>.quiet.divider]:my-3 [&>*:last-child]:animate-fade-in" ref={rowsRef}>
            <LiveViews catalogs={state.access?.catalogs}>
            <MarkdownFiles.Provider value={markdownFiles}>
            {built.rows.length || partials.length ? <RowList waiting={state.inbox.waiting} ticketNames={new Map(state.tickets.map((ticket) => [ticket.ticketId, ticket]))} rows={built.rows} overrides={overrides} cards={cardsFor(state, view)} runningRowId={built.runningRowId} onToggle={toggleRow} onCard={(itemId, open) => actions.rememberCard(view, itemId, open)} now={Date.now()} cacheKey={key} after={echoes.after} readFile={readFile} openQuestions={openQuestions} ticketQuestions={ticketQuestions} answerInterview={actions.answerInterview} newAnswerId={actions.newAnswerId} sendMain={(text, mainQuestionId, mainOptionKey) => actions.send({ kind: "main" }, text, { mainQuestionId, ...(mainOptionKey && { mainOptionKey }), reply: false })} onOpenReport={view.kind === "main" ? (ticketId, seq) => actions.open({ kind: "report", ticketId, seq }, "center") : undefined} speaker={speaker} /> : <Placeholder state={state} view={view} />}
            {partials.map(({ partial, tag }) => <StreamingRow key={`${tag ?? ""}:${partial.gen}`} partial={partial} tag={tag} now={Date.now()} speaker={speaker} />)}
            </MarkdownFiles.Provider>
            </LiveViews>
            {echoes.tail}
            {view.kind === "ticket" ? <TicketTail view={view} /> : null}
          </div>
          <WorkingIndicator view={view} />
        </div>
      </div>
      <button type="button" className="conv-bottom absolute bottom-3 left-1/2 size-8 rounded-full border border-soft bg-paper text-ink [transform:translateX(-50%)]" title="최신 기록으로 이동" aria-label="최신 기록으로 이동" ref={bottomRef} hidden onClick={jumpToBottom}>{"\u2193"}</button>
    </>
  );
});
