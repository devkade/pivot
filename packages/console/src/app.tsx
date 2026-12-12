import { useLayoutEffect, useRef } from "react";
import type { Console } from "./lib/console.tsx";
import { useMedia, useStore } from "./lib/hooks.ts";
import { place } from "./state/overlay-history.ts";
import { CommandPalette } from "./parts/palette.tsx";
import { SettingsPage } from "./parts/settings.tsx";
import { ShortcutsSheet } from "./parts/sheet.tsx";
import { WorkspaceDialog } from "./parts/workspace-dialog.tsx";
import { editableSelector, holdsPlace, type Overlay, overlayOf, pageShortcut } from "./state/shortcuts.ts";
import { Desktop } from "./shells/desktop.tsx";
import { contentOf, inputOf } from "./shells/focus.ts";
import { Phone } from "./shells/phone.tsx";
import { titleOf } from "./state/actions/index.ts";
import { canConfirmReport } from "./state/actions/selectors.ts";
import { pageTitle } from "./state/route.ts";
import { sameView, type State, viewOfKey } from "./state/store.ts";
import { applyTheme, darkMediaQuery } from "./state/theme.ts";

// Read the viewport, not the user agent; swapping the frame leaves the store in place.
const PHONE_QUERY = "(max-width: 720px)";

/** Closes the one surface over the page that is open now, as Escape and Back both do. */
function closeOverlay({ store, actions }: Console, overlay: Overlay): void {
  const { state } = store;
  if (overlay === "picture") actions.setPictureOpen(false);
  else if (overlay === "workspace") actions.setWorkspaceOpen(false);
  else if (overlay === "palette") actions.setPaletteOpen(false);
  else if (overlay === "sheet") actions.setSheetOpen(false);
  else if (overlay === "settings") actions.setSettingsOpen(false);
  else if (overlay === "drawer") actions.setDrawer(undefined);
  else if (state.openPicker !== undefined) {
    // The popover is the composer's own, so the control that opened it takes focus back.
    const popover = document.querySelector<HTMLElement>("#app .agent-popover:not([hidden])");
    const toggle = popover && document.querySelector<HTMLElement>(`#app [aria-controls="${CSS.escape(popover.id)}"]`);
    actions.setPicker(state.view, undefined);
    toggle?.focus();
  }
}

function handleKey(event: KeyboardEvent, console: Console, shell: "phone" | "desktop") {
  const { store, actions } = console;
  const { state } = store;
  const target = event.target instanceof Element ? event.target : null;
  const overlay = overlayOf(state, shell);
  const row = target?.closest<HTMLElement>("[data-inbox-report]");
  // Focus inside the Inbox owns the target, including questions and group controls that have no handle action.
  const candidate = target?.closest(".inbox-rows")
    ? row?.dataset.inboxReport !== undefined && row.dataset.inboxSeq !== undefined
      ? { kind: "report" as const, ticketId: row.dataset.inboxReport, seq: Number(row.dataset.inboxSeq) }
      : undefined
    : state.view;
  const report = canConfirmReport(state, candidate) ? candidate : undefined;
  const id = pageShortcut(event, {
    overlay,
    editable: target?.closest(editableSelector) != null,
    composer: target?.matches(".composer textarea") ?? false,
    dedicated: target?.closest('[role="menu"], [role="listbox"], [role="separator"]') != null,
    hasTab: state.tabs.some((tab) => sameView(tab, state.view)),
    hasReport: report !== undefined,
  });
  if (!id) return;
  // Only the topmost surface may receive this event. Local controls have already had first refusal.
  if (id === "escape") {
    event.preventDefault();
    if (overlay !== undefined) closeOverlay(console, overlay);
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
  else if (id === "close-tab") actions.closeTab(state.view);
  else if (id === "fold-inbox") actions.toggleInboxList();
  else if (id === "palette") actions.setPaletteOpen(true);
  else if (id === "fold-main") actions.setMainHidden(!state.mainHidden);
  else if (id === "settings") actions.setSettingsOpen(true);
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

function usePageEffects({ store, actions }: Console, shell: "phone" | "desktop") {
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
    const onKey = (event: KeyboardEvent) => handleKey(event, { store, actions }, shell);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [store, actions, shell]);
}

/**
 * An overlay that takes Back holds one entry in the page's history, so Back closes it and leaves the view behind it where
 * it was (overlay-history.ts). The entry goes away when the page closes the overlay itself, so a drawer shut by its scrim
 * still costs one press to leave the view, not two. Rendered for its effects only.
 */
function OverlayHistory({ shell }: { readonly shell: "phone" | "desktop" }) {
  // Every topic `overlayOf` reads, so which surface is on top is answered by this component and not by App's re-renders.
  const { actions, store, state } = useStore("frame", "sheet", "workspace", "palette", "settings", "picture", "picker", "visit");
  const open = holdsPlace(state, shell);
  useLayoutEffect(() => {
    if (!open) {
      place.close();
      return;
    }
    place.open();
    // The entry an overlay pushes is where the page's own run of visits ends: what lay ahead of the page is gone.
    actions.setVisit(state.visit.at, state.visit.at);
  }, [open, actions, state.visit.at]);
  useLayoutEffect(() => {
    const onPop = () => {
      const person = place.popped();
      // A press over the page closes whatever is on top, dialog or not — the same thing Escape does — and a surface that
      // holds a place in the history keeps it, so the next press closes that and not the view behind it.
      const overlay = overlayOf(store.state, shell);
      if (person && overlay !== undefined) closeOverlay({ store, actions }, overlay);
      if (holdsPlace(store.state, shell)) place.open();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [store, actions, shell]);
  return null;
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
    if (state.view.kind !== "main" || state.settingsOpen || state.paletteOpen || state.workspaceOpen || state.sheetOpen || state.pictureOpen) return;
    const input = inputOf(kind, state);
    if (focusable(input)) input.focus({ preventScroll: true });
  }, [selection, state, kind]);
}

export function App() {
  const { store, actions, state } = useStore("status", "main-news", "palette", "workspace", "settings", "theme", "picture");
  const kind = useMedia(PHONE_QUERY) ? "phone" : "desktop";
  usePageEffects({ store, actions }, kind);
  useMainSelectionFocus(kind);

  return (
    <>
      <OverlayHistory shell={kind} />
      {/* biome-ignore lint/a11y/useValidAnchor: The skip link navigates within the page without overwriting the route fragment. */}
      <a
        className="skip-link fixed top-2 left-2 z-100 inline-flex min-h-(--target) min-w-(--target) items-center rounded-sm border border-line bg-paper px-3 text-sm text-ink no-underline [transform:translateY(-200%)] focus:transform-none"
        href="#body"
        inert={state.paletteOpen || state.workspaceOpen || state.settingsOpen || state.pictureOpen}
        onClick={(event) => {
          event.preventDefault();
          const content = contentOf(kind, store.state);
          if (!content) return;
          content.tabIndex = -1;
          content.focus();
        }}
      >
        본문으로 건너뛰기
      </a>
      <div id="app" data-shell={kind} className="peer h-full" inert={state.paletteOpen || state.workspaceOpen || state.settingsOpen || state.pictureOpen}>
        {kind === "phone" ? <Phone /> : <Desktop />}
      </div>
      {/* Settings sits outside the inert shell, so it needs its own device marker for phone field sizing. */}
      {state.settingsOpen && <SettingsPage shell={kind} />}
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
      <ShortcutsSheet shell={kind} fallbackFocus={() => fallbackFocus(kind, store.state)} />
    </>
  );
}
