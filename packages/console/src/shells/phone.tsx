import { useEffect, useLayoutEffect, useRef } from "react";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { Composer } from "../parts/composer.tsx";
import { Conversation } from "../parts/conversation.tsx";
import { Connection, Identity, PanelToggle, StopMain, Tailnet, ViewTitle } from "../parts/header.tsx";
import { Icon } from "../parts/icons.tsx";
import { Panels } from "../parts/panels.tsx";
import { TicketHead } from "../parts/ticket-head.tsx";
import { TicketList } from "../parts/tickets.tsx";
import { Usage } from "../parts/usage.tsx";
import { MAIN } from "../state/store.ts";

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
  const { actions, store, state } = useStore("frame", "panel", "view", "query");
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

  // The palette's Inbox ends in the phone's list; the list is under the panel, so the panel goes first.
  useStoreEvent("inbox", () => {
    actions.setPanelOpen(false);
    actions.setPhoneList(true);
  });
  // The palette's list row toggles the same list as the top bar's button.
  useStoreEvent("inbox-list", () => {
    actions.setPanelOpen(false);
    actions.setPhoneList(!store.state.phoneList);
  });
  // `]` folds or unfolds the list here too, so the palette's key hint and the shortcuts sheet stay true.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "]" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']") !== null) return;
      event.preventDefault();
      actions.setPanelOpen(false);
      actions.setPhoneList(!store.state.phoneList);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions, store]);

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
          onClick={() => {
            // The two ways out in the top bar close the panel first, so what they open can show.
            const show = store.state.panelOpen || !store.state.phoneList;
            actions.setPanelOpen(false);
            actions.setPhoneList(show);
          }}
        >
          <Icon name="tickets" size={22} />
        </button>
        <h1 className="phone-heading m-0 ml-1 flex min-w-0 flex-auto [font:inherit]"><ViewTitle /></h1>
        <button
          className="act grid size-(--target) flex-none place-items-center rounded-md text-mute hover:text-ink aria-[current=page]:bg-block aria-[current=page]:text-ink"
          type="button"
          title="Main"
          aria-label="Main"
          aria-current={state.view.kind === "main" ? "page" : undefined}
          onClick={() => {
            actions.setPanelOpen(false);
            actions.open(MAIN);
          }}
        >
          <Icon name="main" size={22} />
        </button>
        <StopMain />
        <Connection />
        <PanelToggle />
      </header>
      <main className="phone-screens relative flex min-h-0 min-w-0 flex-col [grid-area:screens]" inert={state.panelOpen}>
        <section ref={item} className="phone-item flex min-h-0 flex-1 flex-col" aria-label="열린 대화" inert={listShown}>
          <div className="center-conversation flex min-h-0 flex-1 flex-col">
            <TicketHead view={state.view} />
            <Conversation view={state.view} />
          </div>
          <div className="center-composer flex-none">
            <Composer view={state.view} />
            <Usage view={state.view} />
          </div>
        </section>
        <section ref={list} className="phone-list absolute inset-0 z-5 flex flex-col bg-chrome pb-[env(safe-area-inset-bottom)]" id={LIST_ID} aria-label="사이드바" hidden={!listShown}>
          {/* The sidebar drawer: the Workspace list over the Ticket list, the same two sections as the desktop sidebar. */}
          <div className="drawer-ws flex-none border-b border-hair px-2 py-2">
            <h2 className="m-0 px-2 py-1 text-xs font-semibold text-mute">Workspace</h2>
            <button
              type="button"
              className="ws-item flex min-h-8 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm text-mute hover:bg-block hover:text-ink"
              onClick={() => {
                actions.setPanelOpen(false);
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
                actions.setPanelOpen(false);
                actions.setPhoneList(false);
                actions.open(MAIN);
              }}
            >
              <Icon name="main" />
              <span className="truncate">Main</span>
            </button>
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
          <div className="flex-none"><Identity /><Tailnet /></div>
        </section>
      </main>
      <aside
        className="panel absolute inset-x-0 top-[calc(48px+env(safe-area-inset-top))] bottom-0 z-20 flex flex-col overflow-hidden bg-chrome pb-[env(safe-area-inset-bottom)]"
        id="panel"
        aria-label="패널"
        hidden={!state.panelOpen}
      >
        <Panels />
      </aside>
    </div>
  );
}
