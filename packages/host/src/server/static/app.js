// No build step: plain ES modules, loaded by index.html. The page is three layers:
// - state/: the store, the API client, the URL's view and the actions, with no DOM;
// - parts/: what renders into a box it is given (the transcript, the composer, the lists, the panel);
// - shells/: where the parts sit, one shell per device (desktop and phone), and nothing else.
// This file joins them: one state for the whole visit, and the shell the viewport's width calls for, swapped live when
// the width crosses the threshold, with what is open, the drafts and the reading position kept.

import { createActions, savedChoices } from "./state/actions.js";
import { createClient } from "./state/client.js";
import { formatRoute, pageTitle, parseRoute } from "./state/route.js";
import { firstScreen } from "./state/frame.js";
import { createStore, initialState, MAIN, sameView, viewOfKey } from "./state/store.js";
import { titleOf } from "./parts/header.js";
import { mountShortcutsSheet } from "./parts/sheet.js";
import { isSheetKey } from "./parts/shortcuts.js";
import { mountDesktop } from "./shells/desktop.js";
import { mountPhone } from "./shells/phone.js";

// Prototype v15's threshold: at this width and under, the phone shell. Read from the viewport, never the user agent.
const PHONE_QUERY = "(max-width: 720px)";
const HEALTH_EVERY_MS = 30_000;

const store = createStore(initialState(savedChoices(localStorage)));
const { state } = store;
const client = createClient({ fetch: (...args) => fetch(...args), EventSource, origin: location.origin });
const actions = createActions({ store, client, storage: localStorage, setTimeout: (fn, ms) => setTimeout(fn, ms), randomId: () => crypto.randomUUID() });
const ctx = { store, actions };

const root = document.getElementById("app");
const phone = matchMedia(PHONE_QUERY);
let shell;

function mountShell() {
  const kind = phone.matches ? "phone" : "desktop";
  if (shell?.kind === kind) return;
  shell?.destroy();
  root.dataset.shell = kind;
  shell = { kind, ...(kind === "phone" ? mountPhone(root, ctx) : mountDesktop(root, ctx)) };
}

// The URL names the open view, and opening a view writes the URL. An empty or malformed fragment, or a Ticket the host
// does not know, opens Main, and the address is corrected to say so.
const routedView = () => actions.resolve(parseRoute(location.hash) ?? MAIN);
function writeRoute(push) {
  const hash = formatRoute(state.view);
  if (location.hash === hash) return;
  if (push) history.pushState(null, "", hash);
  else history.replaceState(null, "", hash);
}

// The tab names the open view, then which Pivot this console is attached to, so a dev page is never mistaken for prod.
const writeTitle = () => (document.title = pageTitle(titleOf(state, state.view), state.access?.identity?.instance));
for (const event of ["access", "view", "tickets", "ticket"]) store.on(event, writeTitle);

mountShortcutsSheet(document.body, ctx, { fallbackFocus: () => shell?.input() });

// The skip link moves focus to the shell's content (its <main>, or Main while it lies over the body), past the frame's
// controls; the fragment stays the route.
document.querySelector(".skip-link").addEventListener("click", (event) => {
  event.preventDefault();
  const content = shell.content();
  content.tabIndex = -1;
  content.focus();
});

// The one status line says what the last action did (the actions clear it when another view opens).
const statusLine = document.querySelector(".status-line");
store.on("status", () => (statusLine.textContent = state.status));

// Focus goes back to what opened the panel once it closes, when focus was in it (and so would fall to the page).
let panelOpener;
store.on("panel", () => {
  if (state.panelOpen) {
    panelOpener ??= document.activeElement;
    return;
  }
  const opener = panelOpener;
  panelOpener = undefined;
  const focused = document.activeElement;
  if (focused === document.body || document.getElementById("panel")?.contains(focused)) {
    // After the shell has heard the panel close too: the phone keeps what lay under the panel inert until then.
    queueMicrotask(() => {
      if (opener?.isConnected && opener !== document.body) opener.focus();
      else shell?.input()?.focus();
    });
  }
});

// Escape closes whichever popover is open, then the panel, from any focus, and focus returns to what opened it.
// ⌘. / Ctrl+. toggles the panel. Shift+Tab cycles the open conversation's thinking level, like Pi; the browser's own
// focus shift is prevented only when there is a level to go to.
document.addEventListener("keydown", (event) => {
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
  if (event.key === "Escape") {
    if (state.openPicker !== undefined) {
      event.preventDefault();
      const popover = [...root.querySelectorAll(".agent-popover")].find((node) => !node.hidden);
      const toggle = popover && root.querySelector(`[aria-controls="${popover.id}"]`);
      actions.setPicker(state.view, undefined);
      toggle?.focus();
      return;
    }
    if (state.panelOpen) {
      event.preventDefault();
      actions.setPanelOpen(false);
      return;
    }
    if (state.phoneList && shell?.kind === "phone") {
      event.preventDefault();
      actions.setPhoneList(false);
    }
    return;
  }
  // Alt+M shows or hides Main's sidebar on the desktop; by the physical key, since Alt turns M into another character
  // on a Mac.
  if (event.altKey && !event.metaKey && !event.ctrlKey && event.code === "KeyM") {
    event.preventDefault();
    actions.setMainHidden(!state.mainHidden);
    return;
  }
  if (event.key === "." && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    actions.setPanelOpen(!state.panelOpen);
    return;
  }
  if (event.key !== "Tab" || !event.shiftKey) return;
  // The level that changes is the conversation in focus: on the desktop Main's composer sits beside an open Ticket tab.
  const focused = viewOfKey(document.activeElement?.closest(".composer[data-view], .conv[data-view]")?.dataset.view);
  if (actions.cycleThinking(focused ?? state.view)) event.preventDefault();
});

window.addEventListener("focus", () => void actions.refreshTickets());
setInterval(() => void actions.refreshHealth(), HEALTH_EVERY_MS);

await actions.refreshTickets();
// Main's entries are how the page hears that the Tickets changed, so Main is followed for the whole visit.
actions.followTicketChanges();
void actions.refreshHealth();
void actions.refreshAccess();
// A fresh open shows the view the URL names; with none named, Main: enlarged on the desktop, full screen on the phone
// (decision D10).
const named = parseRoute(location.hash);
const first = firstScreen(named === undefined ? undefined : await actions.resolve(named));
if (first.mainWide) actions.setMainWide(true);
actions.open(first.view);
writeRoute(false);
store.on("view", () => writeRoute(true));
window.addEventListener("hashchange", async () => {
  const view = await routedView();
  if (!sameView(view, state.view)) actions.open(view);
  writeRoute(false);
});
mountShell();
phone.addEventListener("change", mountShell);
