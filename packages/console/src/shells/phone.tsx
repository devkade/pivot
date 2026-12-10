import { useLayoutEffect, useRef } from "react";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { CONVERSATION_CLASS } from "../lib/classes.ts";
import { Composer } from "../parts/composer.tsx";
import { Conversation } from "../parts/conversation.tsx";
import { Connection, Identity, StopMain, Tailnet, Update, ViewTitle } from "../parts/header.tsx";
import { Icon } from "../parts/icons.tsx";
import { InboxList } from "../parts/inbox.tsx";
import { JobsPane } from "../parts/jobs.tsx";
import { LocationBar } from "../parts/location-bar.tsx";
import { ReportPage } from "../parts/report-page.tsx";
import { TicketHead } from "../parts/ticket-head.tsx";
import { TicketList } from "../parts/tickets.tsx";
import { Usage } from "../parts/usage.tsx";
import { JOBS, MAIN, viewKey } from "../state/store.ts";

const LIST_ID = "phone-list";

function useVisualViewport() {
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const element = frame.current;
    if (!viewport || !element) return;
    // The keyboard shrinks the visual viewport, not the page. Only the conversation gives up height.
    const fit = () => {
      element.style.height = `${viewport.height}px`;
      element.style.transform = viewport.offsetTop ? `translateY(${viewport.offsetTop}px)` : "";
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);
  return frame;
}

export function Phone() {
  const { actions, store, state } = useStore("frame", "view", "query");
  const frame = useVisualViewport();
  const list = useRef<HTMLElement>(null);
  const item = useRef<HTMLElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  const listScroll = useRef(0);
  const focusListButton = useRef(false);
  const listShown = state.phoneList;

  useLayoutEffect(() => store.on("frame", () => {
    // The drawer's Ticket list is the scroller; hidden, it loses its layout. Save its scrollTop before React hides it.
    const nav = list.current?.querySelector<HTMLElement>(".nav-items");
    if (!store.state.phoneList && nav && list.current && !list.current.hidden) listScroll.current = nav.scrollTop;
    focusListButton.current = store.state.phoneList && Boolean(item.current?.contains(document.activeElement));
  }), [store]);

  useLayoutEffect(() => {
    const nav = list.current?.querySelector<HTMLElement>(".nav-items");
    if (listShown && nav) nav.scrollTop = listScroll.current;
    if (listShown && (focusListButton.current || item.current?.contains(document.activeElement))) listButton.current?.focus();
    focusListButton.current = false;
  }, [listShown]);

  // The palette's Inbox ends in the phone's list.
  useStoreEvent("inbox", () => {
    actions.setPhoneList(true);
  });
  // A Report's 'Main 대화로': the phone shows Main by opening it, full screen, at the card it was asked to show.
  useStoreEvent("report-focus", () => {
    actions.open(MAIN);
  });
  // The palette's list row toggles the same list as the top bar's button.
  useStoreEvent("inbox-list", () => {
    actions.setPhoneList(!store.state.phoneList);
  });
  // The palette shows the fold or unfold its row would perform.
  useLayoutEffect(() => {
    actions.setInboxListShown(listShown);
  }, [listShown, actions]);

  return (
    <div ref={frame} className="frame phone fixed inset-x-0 top-0 grid h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] [grid-template-areas:'top'_'screens']">
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: Preserve the legacy top bar's region label. */}
      <header
        className="topbar flex h-[calc(48px+env(safe-area-inset-top))] flex-none items-center gap-1 overflow-x-auto border-b border-hair bg-chrome px-1 pt-[env(safe-area-inset-top)] font-mono text-xs leading-auto whitespace-nowrap text-mute [grid-area:top]"
        aria-label="상단 표시줄"
      >
        <button
          ref={listButton}
          className="act phone-list-toggle grid size-(--target) flex-none place-items-center rounded-md text-mute hover:text-ink aria-expanded:bg-block aria-expanded:text-ink"
          type="button"
          title="사이드바"
          aria-label="사이드바"
          aria-controls={LIST_ID}
          aria-expanded={listShown}
          onClick={() => actions.setPhoneList(!store.state.phoneList)}
        >
          <Icon name="tickets" size={22} />
        </button>
        <h1 className="phone-heading m-0 ml-1 flex min-w-0 flex-auto [font:inherit]"><ViewTitle /></h1>
        <Update />
        <button
          className="act grid size-(--target) flex-none place-items-center rounded-md text-mute hover:text-ink aria-[current=page]:bg-block aria-[current=page]:text-ink"
          type="button"
          title="Main"
          aria-label="Main"
          aria-current={state.view.kind === "main" ? "page" : undefined}
          onClick={() => actions.open(MAIN)}
        >
          <Icon name="main" size={22} />
        </button>
        <StopMain />
        <Connection />
      </header>
      <main className="phone-screens relative flex min-h-0 min-w-0 flex-col [grid-area:screens]">
        <section ref={item} className="phone-item flex min-h-0 flex-1 flex-col" aria-label="열린 대화" inert={listShown}>
          {state.view.kind === "jobs" ? (
            <JobsPane />
          ) : state.view.kind === "report" ? (
            <>
              <LocationBar view={state.view} />
              <ReportPage key={viewKey(state.view)} view={state.view} />
            </>
          ) : (
            <>
              <div className={CONVERSATION_CLASS}>
                <TicketHead view={state.view} />
                <Conversation view={state.view} />
              </div>
              <div className="center-composer flex-none">
                <Composer view={state.view} />
                <Usage view={state.view} />
              </div>
            </>
          )}
        </section>
        <section ref={list} className="phone-list absolute inset-0 z-5 flex flex-col bg-chrome pb-[env(safe-area-inset-bottom)]" id={LIST_ID} aria-label="사이드바" hidden={!listShown}>
          {/* The sidebar drawer: the Workspace list over the Ticket list, the same two sections as the desktop sidebar. */}
          <div className="drawer-ws flex-none border-b border-hair px-2 py-2">
            <h2 className="m-0 px-2 py-1 text-xs font-semibold text-mute">Workspace</h2>
            <button
              type="button"
              className="ws-item flex min-h-8 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm text-mute hover:bg-block hover:text-ink"
              onClick={() => {
                actions.setPhoneList(false);
                actions.open(MAIN);
              }}
            >
              <Icon name="inbox" />
              <span className="truncate">Inbox</span>
            </button>
            <button
              type="button"
              className="ws-item flex min-h-8 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm text-mute hover:bg-block hover:text-ink"
              onClick={() => {
                actions.setPhoneList(false);
                actions.open(MAIN);
              }}
            >
              <Icon name="main" />
              <span className="truncate">Main</span>
            </button>
          </div>
          {/* v29p's left drawer is the Inbox: its bands sit over the Ticket list, each scrolling on its own. */}
          <div className="drawer-inbox flex max-h-[45%] min-h-0 flex-none flex-col border-b border-hair">
            <h2 className="m-0 px-4 pt-2 text-xs font-semibold text-mute">Inbox</h2>
            <InboxList />
          </div>
          <input
            className="phone-search mx-3 my-2 block w-[calc(100%-24px)] flex-none rounded-sm border border-line bg-paper px-3 py-0 text-base"
            type="search"
            placeholder="예: 빌드"
            aria-label="Ticket 검색"
            value={state.query}
            onChange={(event) => actions.setQuery(event.currentTarget.value)}
          />
          <TicketList mainItem={false} />
          <div className="drawer-foot flex-none border-t border-hair px-2 py-2">
            <div className="drawer-actions flex items-center gap-1">
              <button
                type="button"
                className="drawer-action flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-sm text-mute hover:bg-block hover:text-ink"
                onClick={() => {
                  actions.setPhoneList(false);
                  actions.open(JOBS);
                }}
              >
                <Icon name="jobs" />
                <span className="truncate">작업</span>
              </button>
              <button
                type="button"
                className="drawer-action flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-sm px-2 text-left text-sm text-mute hover:bg-block hover:text-ink"
                onClick={() => {
                  actions.setPhoneList(false);
                  actions.setSettingsOpen(true);
                }}
              >
                <Icon name="settings" />
                <span className="truncate">설정</span>
              </button>
            </div>
            <div className="flex-none"><Identity /><Tailnet /></div>
          </div>
        </section>
      </main>
    </div>
  );
}
