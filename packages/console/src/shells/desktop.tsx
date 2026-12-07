import { type CSSProperties, type MouseEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useMedia, useStore, useStoreEvent } from "../lib/hooks.ts";
import { Composer } from "../parts/composer.tsx";
import { Conversation } from "../parts/conversation.tsx";
import { Connection, Health, Identity, StopMain, Tailnet } from "../parts/header.tsx";
import { Icon, type IconName } from "../parts/icons.tsx";
import { Panels } from "../parts/panels.tsx";
import { InboxList, inboxRows } from "../parts/inbox.tsx";
import { TicketHead } from "../parts/ticket-head.tsx";
import { TicketList } from "../parts/tickets.tsx";
import { Usage } from "../parts/usage.tsx";
import { lookOf } from "../state/model.ts";
import { MAIN } from "../state/store.ts";
import { BODY_PANEL_ID, TabStrip, tabId } from "./desktop-tabs.tsx";

// At 1230 px, the 232 px Workspace sidebar, the 288 px Inbox list and the 380 px Main leave the body 330 px to read and
// write in. Narrower than that the Workspace sidebar and the Inbox list each lie over the body, one at a time.
const NARROW_QUERY = "(max-width: 1229px)";
const TB = "tb inline-flex min-h-7 min-w-7 items-center justify-center gap-1 rounded-sm px-1 text-xs text-mute hover:bg-block hover:text-ink aria-pressed:bg-block aria-pressed:text-ink";
const REGION_TITLE = "m-0 text-xs font-semibold text-mute";
const CONVERSATION = "center-conversation flex min-h-0 flex-1 flex-col";
const COMPOSER = "center-composer flex-none";

type FocusRegion = "main" | "sidebar" | "inbox" | "body";
// A narrow window has no room for a sidebar column: one of its two panes lies over the body, on request.
type Peek = "sidebar" | "inbox" | undefined;
// The Inbox rail's dots, by the tone the list already gives each status.
const DOT: Readonly<Record<string, string>> = {
  working: "bg-ink",
  completed: "bg-ok",
  failed: "bg-error",
  blocked: "bg-error",
  attention: "bg-warn",
  muted: "bg-faint",
};

type ToggleProps = {
  name: string;
  label: string;
  icon: IconName;
  text?: string;
  onClick: () => void;
  pressed?: boolean;
  expanded?: boolean;
};

type RailProps = {
  readonly waiting: number;
  readonly dots: readonly { readonly id: string; readonly title: string; readonly tone: string }[];
  readonly onOpen: () => void;
};

/** The folded Inbox: a 40 px rail with the number of decisions and one dot per decision. */
function InboxRail({ waiting, dots, onOpen }: RailProps) {
  return (
    <button
      type="button"
      className="inbox-rail flex w-10 flex-none flex-col items-center gap-2 overflow-hidden border-r border-hair bg-chrome py-2 text-mute hover:bg-block hover:text-ink"
      aria-label={waiting > 0 ? `Inbox 목록 펴기 · 결정 ${waiting}건` : "Inbox 목록 펴기"}
      title="Inbox 목록 펴기 (])"
      onClick={onOpen}
    >
      <Icon name="inbox" />
      {waiting > 0 && <span className="min-w-[18px] rounded-full bg-warn px-1 text-center text-xs font-bold text-paper [line-height:18px]">{waiting}</span>}
      <span className="flex min-h-0 flex-col gap-2 overflow-hidden">
        {dots.map((ticket) => (
          <span key={ticket.id} title={ticket.title} className={cx("size-1.5 flex-none rounded-full", DOT[ticket.tone] ?? "bg-faint")} />
        ))}
      </span>
    </button>
  );
}

/** A title-bar toggle: a pressed button for a region that is shown, and the pressed background is what says so. */
function Toggle({ name, label, icon, text, onClick, pressed, expanded }: ToggleProps) {
  return (
    <button
      type="button"
      className={cx(TB, name)}
      title={label}
      aria-label={text === undefined ? label : undefined}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={expanded === undefined ? undefined : "panel"}
      onClick={onClick}
    >
      <Icon name={icon} />
      {text !== undefined && <span>{text}</span>}
    </button>
  );
}

export function Desktop() {
  const { actions, store, state } = useStore("frame", "panel", "view", "query", "tickets");
  const narrow = useMedia(NARROW_QUERY);
  // Narrow windows overlay the Workspace sidebar or the Inbox list on the body; peeking doesn't change the saved
  // wide-window sidebar preference.
  const [peek, setPeek] = useState<Peek>();
  const sideShown = narrow ? peek === "sidebar" : !state.sidebarHidden;
  const inboxShown = narrow ? peek === "inbox" : true;
  const folded = !narrow && state.listHidden;
  // The rail summarizes the minimal Inbox: each blocking question, one dot per decision.
  const decisions = inboxRows(state.tickets);
  const waiting = decisions.length;
  const dots = decisions.map(({ ticket, question }) => ({
    id: `${ticket.ticketId}:${question.id ?? question.askedAt}`,
    title: question.text ?? ticket.title ?? ticket.ticketId,
    tone: lookOf(ticket.status).tone,
  }));
  const hidden = state.mainHidden;
  const wide = state.mainWide && !hidden;
  // An enlarged Main makes the body - and the Inbox inside it - invisible and inert, so it is not in sight.
  const inboxListShown = !wide && (narrow ? inboxShown : !state.listHidden);
  const right = state.sidebarSide === "right";
  const tab = state.view.kind !== "main";
  const sideLabel = right ? "사이드바는 왼쪽으로, Main은 오른쪽으로 이동" : "사이드바는 오른쪽으로, Main은 왼쪽으로 이동";
  const columns: CSSProperties & Record<"--side-w" | "--main-w", string> = {
    "--side-w": narrow || !sideShown ? "0px" : "232px",
    "--main-w": hidden ? "0px" : narrow ? "clamp(240px, 32vw, 380px)" : "380px",
  };

  const frame = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<FocusRegion | undefined>(undefined);
  const sessionFocus = useRef(false);

  const rememberFocus = useCallback(() => {
    const focused = document.activeElement;
    if (!frame.current?.contains(focused)) return;
    if (focused?.closest(".mainbar")) pendingFocus.current = "main";
    else if (focused?.closest(".sidebar")) pendingFocus.current = "sidebar";
    else if (focused?.closest(".inbox")) pendingFocus.current = "inbox";
    else if (focused?.closest(".body")) pendingFocus.current = "body";
    else pendingFocus.current = undefined;
  }, []);

  function closePeek() {
    rememberFocus();
    setPeek(undefined);
  }

  function toggleInbox() {
    rememberFocus();
    if (inboxListShown) {
      if (narrow) setPeek(undefined);
      else actions.setListHidden(true);
      return;
    }
    if (wide) actions.setMainWide(false);
    if (narrow) setPeek("inbox");
    else actions.setListHidden(false);
  }

  useStoreEvent("frame", rememberFocus);
  // Every Inbox entry point (the sidebar, the palette) ends here; a narrow window opens its overlay too.
  useStoreEvent("inbox", () => {
    rememberFocus();
    if (narrow) setPeek("inbox");
  });
  // The palette's list row and `]` show the Inbox when it is not in sight (an enlarged Main hides the body), else
  // fold it: the saved rail wide, the overlay narrow.
  useStoreEvent("inbox-list", toggleInbox);
  useStoreEvent("panel", rememberFocus);
  useStoreEvent("view", closePeek);
  // The palette shows the fold or unfold its row would perform, whatever made the list visible.
  useLayoutEffect(() => {
    actions.setInboxListShown(inboxListShown);
  }, [inboxListShown, actions]);
  useLayoutEffect(() => {
    // Remember focus before the narrower layout can hide a previously visible sidebar.
    const media = matchMedia(NARROW_QUERY);
    const resetPeek = () => {
      rememberFocus();
      setPeek(undefined);
    };
    media.addEventListener("change", resetPeek);
    return () => media.removeEventListener("change", resetPeek);
  }, [rememberFocus]);

  // A hidden or inert region may have already lost focus by the time React has committed it.
  useLayoutEffect(() => {
    rememberFocus();
    if (sessionFocus.current) {
      sessionFocus.current = false;
      if (!sideShown) frame.current?.querySelector<HTMLElement>(".body .composer-input")?.focus();
      return;
    }
    const region = pendingFocus.current;
    pendingFocus.current = undefined;
    if (hidden && region === "main") frame.current?.querySelector<HTMLElement>(".toggle-main")?.focus();
    if (!sideShown && region === "sidebar") frame.current?.querySelector<HTMLElement>(".toggle-sidebar")?.focus();
    if (region === "inbox" && folded) frame.current?.querySelector<HTMLElement>(".inbox-rail")?.focus();
    // The narrow Inbox lies over the body and is gone; focus goes to what it opened, not to a hidden row.
    if (region === "inbox" && narrow && !inboxShown) {
      const composer = frame.current?.querySelector<HTMLElement>(".body .composer-input");
      if (composer) composer.focus();
      else {
        const body = frame.current?.querySelector<HTMLElement>(".body");
        if (body) body.tabIndex = -1;
        body?.focus();
      }
    }
    if (wide && region === "body") frame.current?.querySelector<HTMLElement>(".mainbar .composer-input")?.focus();
  });

  // `]` folds the list on a wide window; on a narrow one it opens and closes the overlay. A field keeps its own `]`.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "]" || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']") !== null) return;
      event.preventDefault();
      actions.toggleInboxList();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actions]);

  function setSidebarShown(next: boolean) {
    if (narrow) {
      rememberFocus();
      setPeek(next ? "sidebar" : undefined);
    } else actions.setSidebarHidden(!next);
  }

  // Folding from the pane's own header or its handle. A narrow window folds its overlay with the same gesture that `]`
  // uses, so the header and the key never disagree; a wide one saves the fold to its rail.
  function foldInbox() {
    rememberFocus();
    if (narrow) {
      setPeek(undefined);
      return;
    }
    actions.setListHidden(true);
  }

  // The Main workspace: Main covers the body, and the body's tabs stay under it.
  function openMain() {
    actions.open(MAIN);
    actions.setMainWide(true);
  }

  function onInboxClick(event: MouseEvent<HTMLElement>) {
    // Picking from the list closes it, including the item that's already open.
    if (event.target instanceof Element && event.target.closest(".inbox-row")) closePeek();
  }

  function onSidebarClick(event: MouseEvent<HTMLElement>) {
    // A narrow sidebar is the drawer: picking a Ticket closes it, even the Ticket that is already open, and the
    // session it opens takes focus.
    if (!narrow) return;
    if (!(event.target instanceof Element) || event.target.closest(".nav-item") === null) return;
    rememberFocus();
    sessionFocus.current = true;
    setPeek(undefined);
  }

  return (
    <div
      ref={frame}
      className={cx(
        "frame desk grid h-full grid-rows-[40px_minmax(0,1fr)_28px]",
        right
          ? `grid-cols-[var(--main-w)_minmax(0,1fr)_var(--side-w)] [grid-template-areas:'title_title_title'_'aux_body_side'_'status_status_status']`
          : `grid-cols-[var(--side-w)_minmax(0,1fr)_var(--main-w)] [grid-template-areas:'title_title_title'_'side_body_aux'_'status_status_status']`,
      )}
      data-side={state.sidebarSide}
      data-narrow={narrow}
      data-main-wide={wide}
      style={columns}
    >
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: Preserve the legacy title bar's region label. */}
      <header
        aria-label="제목 표시줄"
        className="titlebar flex min-w-0 items-center gap-3 border-b border-hair bg-chrome pr-2 pl-3 [grid-area:title] [&>.identity]:min-w-0 [&>.identity]:flex-row [&>.identity]:items-baseline [&>.identity]:gap-2 [&>.identity]:border-none [&>.identity]:p-0"
      >
        <h1 className="brand m-0 text-sm font-semibold">Pivot</h1>
        <Identity />
        <input
          className="title-search mx-auto h-7 min-w-32 flex-[0_1_416px] rounded-sm border border-soft bg-paper px-2 py-0 text-sm"
          type="search"
          placeholder="예: 빌드"
          aria-label="Ticket 검색"
          value={state.query}
          onChange={(event) => {
            actions.setQuery(event.currentTarget.value);
            // The Ticket list lives in the Workspace sidebar: a search must bring that into sight, even from an
            // enlarged Main or a hidden sidebar.
            if (wide) actions.setMainWide(false);
            if (narrow) setPeek("sidebar");
            else if (state.sidebarHidden) actions.setSidebarHidden(false);
          }}
        />
        <div className="tbs inline-flex flex-none items-center gap-1">
          <Toggle name="toggle-sidebar" label="Workspace 사이드바" icon="sidebar" pressed={sideShown} onClick={() => setSidebarShown(!sideShown)} />
          <Toggle
            name="toggle-panel"
            label="패널: 작업, 모델, Extension (⌘. / Ctrl+.)"
            icon="panel"
            expanded={state.panelOpen}
            onClick={() => actions.setPanelOpen(!store.state.panelOpen)}
          />
          <Toggle name="toggle-side" label={sideLabel} icon="swap" onClick={() => actions.setSidebarSide(right ? "left" : "right")} />
          {/* One control, one icon, in both states (v24p): the glyph never changes and `aria-pressed` plus its background
              say whether Main is open, the way the sidebar's button does. Main's own header used to carry a second
              control on the close glyph for the same state, so it read as two different actions. */}
          <Toggle name="toggle-main" label="Main 표시 또는 숨기기 (Alt+M)" icon="main" pressed={!hidden} onClick={() => actions.setMainHidden(!store.state.mainHidden)} />
        </div>
      </header>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: The Ticket rows are native buttons; this click only closes the narrow overlay. */}
      <aside
        aria-label="Workspace"
        className={cx(
          "sidebar flex min-w-0 flex-col overflow-hidden border-hair bg-chrome",
          right ? "border-l" : "border-r",
          narrow ? "z-5 w-[min(18rem,100%)] [box-shadow:0_8px_24px_rgb(0_0_0/0.18)] [grid-area:body]" : "[grid-area:side]",
          narrow && (right ? "justify-self-end" : "justify-self-start"),
        )}
        hidden={!sideShown}
        onClick={onSidebarClick}
      >
        <div className="side-head flex h-9 flex-none items-center gap-2 pr-1 pl-4">
          <h2 className={cx("side-title flex-1", REGION_TITLE)}>Workspace</h2>
          <button type="button" className={cx(TB, "ws-add")} title="새 Workspace (구현 전)" aria-label="새 Workspace 만들기 (구현 전)" onClick={() => actions.setWorkspaceOpen(true)}>
            <Icon name="plus" />
          </button>
        </div>
        <nav className="ws-items flex flex-col gap-1 px-2 py-2" aria-label="Workspace">
          <button
            type="button"
            className={cx("ws-item flex min-h-8 min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm", wide ? "text-mute hover:bg-block hover:text-ink" : "bg-block text-ink")}
            aria-current={wide ? undefined : "page"}
            onClick={() => actions.openInbox()}
          >
            <Icon name="inbox" />
            <span className="truncate">Inbox</span>
          </button>
          <button
            type="button"
            className={cx("ws-item flex min-h-8 min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm", wide ? "bg-block text-ink" : "text-mute hover:bg-block hover:text-ink")}
            aria-current={wide ? "page" : undefined}
            onClick={openMain}
          >
            <Icon name="main" />
            <span className="truncate">Main</span>
          </button>
        </nav>
        <div className="ws-hint mx-2 mt-1 border-t border-hair px-2 py-2 text-xs">
          <b className="block text-ink">Workspace는 지금 Inbox와 Main이에요.</b>
          <span className="mt-1 block text-mute">{"Ticket과 Main을 원하는 배치로 모아 직접 만들 수 있게 될 예정입니다."}</span>
          <button type="button" className="ws-add-hint mt-2 flex items-center gap-1 rounded-sm px-2 text-xs text-mute hover:bg-block hover:text-ink" onClick={() => actions.setWorkspaceOpen(true)}>
            <Icon name="plus" size={14} /> 새 Workspace 구성해 보기
          </button>
        </div>
        {/* The owner's v24p decision: a Ticket's session entry lives here, under the Workspace list, not in the Inbox pane. */}
        <div className="side-tickets flex min-h-0 flex-1 flex-col border-t border-hair pt-1">
          <h2 className={cx("side-tickets-title mx-4 mt-1 mb-1 font-mono text-xs leading-auto text-mute")}>Ticket</h2>
          <TicketList mainItem={false} />
        </div>
      </aside>
      {/* Leave the body laid out beneath enlarged Main so the tabs, drafts and reading positions stay put. */}
      <main aria-label="본문" className={cx("body flex min-h-0 min-w-0 flex-col [grid-area:body]", wide && "invisible")} inert={wide}>
        <div className="body-tabs flex-none border-b border-hair bg-chrome">
          <TabStrip />
        </div>
        <div className="body-panel relative flex min-h-0 flex-1">
          {/* Folded, the Inbox is its 40 px rail; the list stays mounted (hidden) so a fold keeps its content and scroll. */}
          {folded && <InboxRail waiting={waiting} dots={dots} onOpen={() => actions.setListHidden(false)} />}
          {/* The Inbox workspace's list: a fixed 288 px pane on a wide window, an overlay on a narrow one. */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: The nav item's own keyboard activation emits this same click. */}
          <aside
            aria-label="Inbox"
            className={cx(
              "inbox flex min-h-0 flex-none flex-col overflow-hidden border-hair bg-chrome border-r",
              narrow ? "absolute inset-y-0 left-0 z-5 w-[min(18rem,100%)] [box-shadow:0_8px_24px_rgb(0_0_0/0.18)]" : "w-[288px]",
            )}
            hidden={folded || !inboxShown}
            onClick={onInboxClick}
          >
            <div className="inbox-head flex h-9 flex-none items-center gap-2 pr-1 pl-4">
              <h2 className={cx("inbox-title flex-1", REGION_TITLE)}>Inbox</h2>
              <button type="button" className={cx(TB, "inbox-fold")} title="레일로 접기 (])" aria-label="Inbox 목록을 레일로 접기" onClick={foldInbox}>
                <Icon name="panel" />
              </button>
            </div>
            <InboxList />
          </aside>
          {/* The list|Ticket boundary: a 12 px hot zone whose double-click folds the list, as in the prototype. */}
          {!folded && !narrow && (
            <div className="gutter relative z-1 -mr-3 w-3 flex-none hover:bg-block" aria-hidden="true" title="더블클릭: Inbox 목록 접기" onDoubleClick={foldInbox} />
          )}
          <div className="body-content flex min-h-0 min-w-0 flex-1 flex-col" role="tabpanel" id={BODY_PANEL_ID} aria-labelledby={tab ? tabId(state.view) : undefined}>
            <div className="body-empty m-auto max-w-96 p-6 text-center text-mute" hidden={tab}>
              Main은 옆에 있습니다. 목록에서 Ticket을 열면 여기에 표시됩니다.
            </div>
            {/* The wrappers keep their layout, but no tab ever mounts parts for Main. */}
            <div className={CONVERSATION}>
              {tab && <TicketHead view={state.view} />}
              {tab && <Conversation view={state.view} />}
            </div>
            <div className={COMPOSER}>
              {tab && <Composer view={state.view} />}
              {tab && <Usage view={state.view} />}
            </div>
          </div>
        </div>
        <section className="bottom-panel flex min-h-40 flex-[0_0_38%] flex-col overflow-hidden border-t border-hair bg-chrome" id="panel" aria-label="패널" hidden={!state.panelOpen}>
          <Panels />
        </section>
      </main>
      <aside
        aria-label="Main"
        className={cx(
          "mainbar flex min-h-0 min-w-0 flex-col border-hair bg-paper",
          right ? "border-r" : "border-l",
          wide ? (right ? "[grid-area:2/1/3/3]" : "[grid-area:2/2/3/4]") : "[grid-area:aux]",
        )}
        hidden={hidden}
      >
        <header className="mainbar-head flex h-9 flex-none items-center gap-2 pr-1 pl-4">
          <h2 className={cx("mainbar-title flex-1", REGION_TITLE)}>Main</h2>
          <StopMain withMain />
          <button
            type="button"
            className={cx(TB, "mainbar-wide aria-pressed:bg-block")}
            aria-pressed={wide}
            title={wide ? "Main을 사이드바로 되돌리기" : "Main을 본문 위로 넓히기"}
            onClick={() => actions.setMainWide(!store.state.mainWide)}
          >
            <span className="mainbar-wide-icon inline-flex"><Icon name={wide ? "shrink" : "expand"} /></span>
            <span>크게 보기</span>
          </button>
        </header>
        <div className={CONVERSATION}><Conversation view={MAIN} /></div>
        <div className={COMPOSER}><Composer view={MAIN} /><Usage view={MAIN} /></div>
      </aside>
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: Preserve the legacy status bar's region label. */}
      <footer className="statusbar flex min-w-0 items-center gap-4 overflow-hidden border-t border-hair bg-chrome px-3 font-mono text-xs leading-auto whitespace-nowrap text-mute [grid-area:status]" aria-label="상태 표시줄">
        <Connection />
        <Health />
        <Tailnet />
      </footer>
    </div>
  );
}
