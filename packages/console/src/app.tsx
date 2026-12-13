import { useLayoutEffect, useRef } from "react";
import type { Console } from "./lib/console.tsx";
import { useMedia, useStore } from "./lib/hooks.ts";
import { CommandPalette } from "./parts/palette.tsx";
import { UsagePage } from "./parts/usage-page.tsx";
import { SettingsPage } from "./parts/settings.tsx";
import { ShortcutsSheet } from "./parts/sheet.tsx";
import { WorkspaceDialog } from "./parts/workspace-dialog.tsx";
import { editableSelector, pageShortcut, type Overlay } from "./state/shortcuts.ts";
import { Desktop } from "./shells/desktop.tsx";
import { contentOf, inputOf } from "./shells/focus.ts";
import { Phone } from "./shells/phone.tsx";
import { titleOf } from "./state/actions/index.ts";
import { canConfirmReport } from "./state/actions/selectors.ts";
import { pageTitle } from "./state/route.ts";
import { areaView } from "./state/tab-areas.ts";
import { type State, viewOfKey } from "./state/store.ts";
import { applyTheme, darkMediaQuery } from "./state/theme.ts";

// Read the viewport, not the user agent; swapping the frame leaves the store in place.
const PHONE_QUERY = "(max-width: 720px)";

function closeOverlay(event: KeyboardEvent, { store, actions }: Console) {
  const { state } = store;
  if (state.openPicker !== undefined) {
    event.preventDefault();
    const popover = document.querySelector<HTMLElement>("#app .agent-popover:not([hidden])");
    const toggle = popover && document.querySelector<HTMLElement>(`#app [aria-controls="${CSS.escape(popover.id)}"]`);
    actions.setPicker(state.view, undefined);
    toggle?.focus();
  } else if (state.drawer !== undefined && document.getElementById("app")?.dataset.shell === "phone") {
    event.preventDefault();
    actions.setDrawer(undefined);
  }
}

function handleKey(event: KeyboardEvent, console: Console) {
  const { store, actions } = console;
  const { state } = store;
  const target = event.target instanceof Element ? event.target : null;
  const overlay: Overlay | undefined = state.pictureOpen ? "picture" : state.workspaceOpen ? "workspace" : state.paletteOpen ? "palette" : state.sheetOpen ? "sheet" : state.page ? state.page : state.openPicker !== undefined ? "picker" : state.drawer !== undefined && document.getElementById("app")?.dataset.shell === "phone" ? "drawer" : undefined;
  const row = target?.closest<HTMLElement>("[data-inbox-report]");
  // Focus inside the Inbox owns the target, including questions and group controls that have no handle action.
  const candidate = target?.closest(".inbox-rows")
    ? row?.dataset.inboxReport !== undefined && row.dataset.inboxSeq !== undefined
      ? { kind: "report" as const, ticketId: row.dataset.inboxReport, seq: Number(row.dataset.inboxSeq) }
      : undefined
    : state.view;
  const report = canConfirmReport(state, candidate) ? candidate : undefined;
  // The tab a close, a pin or the palette acts on: the one the focused area shows.
  const tabbed = areaView(state.layout, state.layout.focusedArea);
  const id = pageShortcut(event, {
    overlay,
    editable: target?.closest(editableSelector) != null,
    composer: target?.matches(".composer textarea") ?? false,
    dedicated: target?.closest('[role="menu"], [role="listbox"], [role="separator"]') != null,
    hasTab: tabbed !== undefined,
    hasReport: report !== undefined,
  });
  if (!id) return;
  // Only the topmost surface may receive this event. Local controls have already had first refusal.
  if (id === "escape") {
    event.preventDefault();
    if (overlay === "workspace") actions.setWorkspaceOpen(false);
    else if (overlay === "palette") actions.setPaletteOpen(false);
    else if (overlay === "sheet") actions.setSheetOpen(false);
    else if (overlay === "settings" || overlay === "usage") actions.setPage(undefined);
    else closeOverlay(event, console);
    return;
  }
  if (id === "sheet") {
    event.preventDefault();
    actions.setSheetOpen(!state.sheetOpen);
    return;
  }
  if (id === "thinking") {
    // Main can sit beside a Ticket: use the textarea's conversation, never an unrelated active view.
    const focused = target?.closest<HTMLElement>(".composer[data-view]");
    if (actions.cycleThinking(viewOfKey(focused?.dataset.view) ?? state.view)) event.preventDefault();
    return;
  }
  event.preventDefault();
  if (id === "handle-report" && report !== undefined) actions.confirmReport(report);
  else if (id === "close-tab" && tabbed !== undefined) actions.closeTab(tabbed);
  else if (id === "fold-inbox") actions.toggleInboxList();
  else if (id === "palette") actions.setPaletteOpen(true);
  else if (id === "focus-main") actions.focusMain();
  else if (id === "settings") actions.setPage("settings");
}

function focusable(node: HTMLElement | null | undefined): node is HTMLElement {
  if (node === null || node === undefined) return false;
  return node.isConnected && node.closest("[inert]") === null && node.checkVisibility();
}

// The action that closed an overlay can hide the control it would have returned to: hiding Main from the palette
// takes the Main composer with it. Resolve the fallback against the layout that is visible now.
function fallbackFocus(kind: "desktop" | "phone", state: State): HTMLElement | null {
  const input = inputOf(kind, state);
  if (focusable(input)) return input;
  const control = document.querySelector<HTMLElement>(kind === "desktop" ? ".frame .toggle-main" : ".frame .drawer-left-toggle");
  return focusable(control) ? control : null;
}

function usePageEffects({ store, actions }: Console) {
  useLayoutEffect(() => {
    const writeTitle = () => {
      const { state } = store;
      document.title = pageTitle(titleOf(state, state.view), state.access?.identity?.instance);
    };
    // Name the instance too, so a dev console is never mistaken for prod.
    const stop = [store.on("access", writeTitle), store.on("view", writeTitle), store.on("tickets", writeTitle), store.on("ticket", writeTitle)];
    writeTitle();
    return () => {
      for (const off of stop) off();
    };
  }, [store]);

  // The page follows the system until the person picks a scheme; while the choice is the system's, a change of the
  // system's scheme applies at once.
  useLayoutEffect(() => {
    applyTheme(store.state.theme);
    const media = darkMediaQuery();
    const apply = () => {
      if (store.state.theme === "system") applyTheme(store.state.theme);
    };
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [store, store.state.theme]);

  // In the layout phase, not after paint: the shell is on screen the moment this commits, and a key pressed on the frame
  // that first draws it must already be answered (#463).
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => handleKey(event, { store, actions });
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, actions]);
}

// A selection of Main is distinct from an unrelated redraw of the current view. Run after its composer has mounted
// and restored its draft/caret, including when the already-selected Main tab is clicked again.
function useMainSelectionFocus(kind: "desktop" | "phone") {
  const { store, state } = useStore(["view", "main"]);
  const selection = store.version("view", "main");
  const previous = useRef(selection);
  useLayoutEffect(() => {
    if (previous.current === selection) return;
    previous.current = selection;
    if (state.view.kind !== "main" || state.page || state.paletteOpen || state.workspaceOpen || state.sheetOpen || state.pictureOpen) return;
    const input = inputOf(kind, state);
    if (focusable(input)) input.focus({ preventScroll: true });
  }, [selection, state, kind]);
}

export function App() {
  const { store, actions, state } = useStore("status", "main-news", "palette", "workspace", "settings", "theme", "picture");
  const kind = useMedia(PHONE_QUERY) ? "phone" : "desktop";
  usePageEffects({ store, actions });
  useMainSelectionFocus(kind);

  return (
    <>
      {/* biome-ignore lint/a11y/useValidAnchor: The skip link navigates within the page without overwriting the route fragment. */}
      <a
        className="skip-link fixed top-2 left-2 z-100 inline-flex min-h-(--target) min-w-(--target) items-center rounded-sm border border-line bg-paper px-3 text-sm text-ink no-underline [transform:translateY(-200%)] focus:transform-none"
        href="#body"
        inert={state.paletteOpen || state.workspaceOpen || !!state.page || state.pictureOpen}
        onClick={(event) => {
          event.preventDefault();
          const content = contentOf(kind, store.state);
          if (!content) return;
          if (kind === "desktop") actions.focusArea("center");
          content.tabIndex = -1;
          content.focus();
        }}
      >
        본문으로 건너뛰기
      </a>
      <div id="app" data-shell={kind} className="peer h-full" inert={state.paletteOpen || state.workspaceOpen || !!state.page || state.pictureOpen}>
        {kind === "phone" ? <Phone /> : <Desktop />}
      </div>
      {/* Full-page views sit outside the inert shell and need their own device marker for phone field sizing. */}
      {state.page === "settings" && <SettingsPage shell={kind} />}
      {state.page === "usage" && <UsagePage shell={kind} />}
      {/* The page's one live region (#160). A local confirmation (확인함, a copy, a stop) fades as v29p's toast; a new
          answer from Main is only said here, read out but never drawn as a popup, because Main's own entries count it. */}
      <div className="status-line pointer-events-none fixed top-21 left-1/2 z-70 flex max-w-[calc(100vw-24px)] justify-center [transform:translateX(-50%)] peer-data-[shell=phone]:top-38" role="status">
        {state.status === "" ? null : (
          <span key={state.status} className="toast-text animate-toast rounded-[10px] bg-page px-4 py-2 text-center text-sm text-ink shadow-[0_0_0_1px_var(--soft),0_12px_32px_-8px_rgb(0_0_0/0.45)]">
            {state.status}
          </span>
        )}
        {state.mainNews === undefined ? null : <span key={state.mainNews.at} className="main-news sr-only">{state.mainNews.text}</span>}
      </div>
      <CommandPalette
        shell={kind}
        fallbackFocus={() => fallbackFocus(kind, store.state)}
      />
      <WorkspaceDialog
        shell={kind}
        fallbackFocus={() => fallbackFocus(kind, store.state)}
      />
      <ShortcutsSheet fallbackFocus={() => fallbackFocus(kind, store.state)} />
    </>
  );
}
