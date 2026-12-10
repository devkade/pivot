import { useEffect, useLayoutEffect, useRef } from "react";
import type { Console } from "./lib/console.tsx";
import { useMedia, useStore } from "./lib/hooks.ts";
import { CommandPalette } from "./parts/palette.tsx";
import { SettingsPage } from "./parts/settings.tsx";
import { ShortcutsSheet } from "./parts/sheet.tsx";
import { WorkspaceDialog } from "./parts/workspace-dialog.tsx";
import { isCloseTabKey, isSheetKey } from "./parts/shortcuts.ts";
import { Desktop } from "./shells/desktop.tsx";
import { contentOf, inputOf } from "./shells/focus.ts";
import { Phone } from "./shells/phone.tsx";
import { titleOf } from "./state/actions/index.ts";
import { pageTitle } from "./state/route.ts";
import { sameView, type State, viewOfKey } from "./state/store.ts";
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
  // The settings page covers the frame; only its own keys (and the way back) are the page's.
  if (state.settingsOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      actions.setSettingsOpen(false);
    }
    return;
  }
  // The picture viewer owns the keyboard while it is open: its controls zoom, pan and close, and nothing behind hears a
  // shortcut or changes (#392). Its Escape is captured by the viewer before this handler, which closes it.
  if (state.pictureOpen) return;
  if (isSheetKey(event)) {
    event.preventDefault();
    actions.setSheetOpen(!state.sheetOpen);
    return;
  }
  if (state.sheetOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      actions.setSheetOpen(false);
    }
    return;
  }
  // A dialog's field has every other key; only Escape is the page's.
  if (state.workspaceOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      actions.setWorkspaceOpen(false);
    }
    return;
  }
  // The palette's field has every other key; only Escape is the page's.
  if (state.paletteOpen) {
    if (event.key === "Escape") {
      event.preventDefault();
      actions.setPaletteOpen(false);
    }
    return;
  }
  // Browsers may reserve Ctrl+W before dispatching it. Only consume a delivered key when there is a centre tab;
  // with no tab (or during IME composition), the field keeps its native editing behavior.
  if (isCloseTabKey(event) && state.tabs.some((tab) => sameView(tab, state.view))) {
    event.preventDefault();
    actions.closeTab(state.view);
    return;
  }
  // `]` folds or unfolds the Inbox list through the mounted shell. A field keeps its own `]`, and the modal guards
  // above keep a dialog's keyboard to itself, so the background never changes under an open palette or dialog.
  if (event.key === "]" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']") !== null) return;
    event.preventDefault();
    actions.toggleInboxList();
    return;
  }
  if (event.key === "Escape") {
    closeOverlay(event, console);
    return;
  }
  // Cmd/Ctrl+K opens the command palette; the physical key so a layout that moves K still reaches it.
  if (event.code === "KeyK" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    actions.setPaletteOpen(true);
    return;
  }
  // Use the physical key: on a Mac, Alt turns M into another character.
  if (event.altKey && !event.metaKey && !event.ctrlKey && event.code === "KeyM") {
    event.preventDefault();
    actions.setMainHidden(!state.mainHidden);
    return;
  }
  // Cmd/Ctrl+, opens the full-page settings, as the sidebar's settings button does.
  if (event.key === "," && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    actions.setSettingsOpen(true);
    return;
  }
  if (event.key !== "Tab" || !event.shiftKey) return;
  // Main's composer can sit beside an open Ticket; change the conversation in focus, not always the open view.
  const focused = document.activeElement?.closest<HTMLElement>(".composer[data-view], .conv[data-view]");
  if (actions.cycleThinking(viewOfKey(focused?.dataset.view) ?? state.view)) event.preventDefault();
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

  useEffect(() => {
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
    if (state.view.kind !== "main" || state.settingsOpen || state.paletteOpen || state.workspaceOpen || state.sheetOpen || state.pictureOpen) return;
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
      <ShortcutsSheet fallbackFocus={() => fallbackFocus(kind, store.state)} />
    </>
  );
}
