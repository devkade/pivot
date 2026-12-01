// The phone shell, after prototype v15 with its navigation moved up (#195): a top bar that holds the way to the list of
// conversations and to Main, and one thing on screen at a time under it, at the full width: the open conversation (a
// Ticket, All or Main), or the list of conversations laid over it. The panel covers all of it under the top bar. While
// something lies over the content, the content is inert. The parts are the desktop's; this file only places them and
// follows the store's `phoneList` and `panelOpen`. It never reaches the server.

import { mountComposer } from "../parts/composer.js";
import { mountConversation } from "../parts/conversation.js";
import { mountConnection, mountIdentity, mountPanelToggle, mountStopMain, mountTailnet, mountTitle } from "../parts/header.js";
import { icon } from "../parts/icons.js";
import { mountPanels } from "../parts/panels.js";
import { mountTicketHead } from "../parts/ticket-head.js";
import { mountTicketList } from "../parts/tickets.js";
import { mountUsage } from "../parts/usage.js";
import { el } from "../parts/transcript.js";
import { MAIN } from "../state/store.js";

const LIST_ID = "phone-list";

function button(className, label, iconName) {
  const node = el("button", className);
  node.type = "button";
  node.title = label;
  node.setAttribute("aria-label", label);
  node.append(icon(iconName));
  return node;
}

export function mountPhone(root, ctx) {
  const { store, actions } = ctx;
  const { state } = store;
  const openView = { of: () => state.view };
  const frame = el("div", "frame phone");

  const topbar = el("header", "topbar");
  topbar.setAttribute("aria-label", "상단 표시줄");
  // The list's one control: it opens the list over what is open and takes it away again.
  const listButton = button("act phone-list-toggle", "목록", "tickets");
  listButton.setAttribute("aria-controls", LIST_ID);
  // The page's one heading names what is open.
  const heading = el("h1", "phone-heading");
  const mainButton = button("act", "Main", "main");
  topbar.append(listButton, heading, mainButton);

  const screens = el("main", "phone-screens");
  const item = el("section", "phone-item");
  item.setAttribute("aria-label", "열린 대화");
  const conversation = el("div", "center-conversation");
  const composer = el("div", "center-composer");
  item.append(conversation, composer);
  const list = el("section", "phone-list");
  list.id = LIST_ID;
  list.setAttribute("aria-label", "목록");
  const search = el("input", "phone-search");
  search.type = "search";
  search.placeholder = "예: 빌드";
  search.setAttribute("aria-label", "Ticket 검색");
  search.value = state.query;
  list.append(search);
  screens.append(item, list);

  const panel = el("aside", "panel");
  panel.id = "panel";
  panel.setAttribute("aria-label", "패널");
  frame.append(topbar, screens, panel);
  root.append(frame);

  const parts = [
    mountTitle(heading, ctx),
    mountStopMain(topbar, ctx),
    mountConnection(topbar, ctx),
    mountPanelToggle(topbar, ctx),
    mountTicketList(list, ctx),
    mountIdentity(list, ctx),
    mountTailnet(list, ctx),
    mountTicketHead(conversation, ctx, openView),
    mountConversation(conversation, ctx, openView),
    mountComposer(composer, ctx, openView),
    mountUsage(composer, ctx, openView),
    mountPanels(panel, ctx),
  ];

  // The list keeps its own scroll position: hidden, it loses its layout, so bringing it back puts the position back.
  let listScroll = 0;
  function place() {
    const listShown = state.phoneList;
    if (!listShown && !list.hidden) listScroll = list.scrollTop;
    const wasHidden = list.hidden;
    list.hidden = !listShown;
    if (listShown && wasHidden) list.scrollTop = listScroll;
    item.inert = listShown;
    listButton.setAttribute("aria-expanded", String(listShown));
    if (state.view.kind === "main") mainButton.setAttribute("aria-current", "page");
    else mainButton.removeAttribute("aria-current");
    panel.hidden = !state.panelOpen;
    screens.inert = state.panelOpen;
    // Focus never stays in what just went under the list.
    if (listShown && item.contains(document.activeElement)) listButton.focus();
  }
  const off = [store.on("frame", place), store.on("panel", place), store.on("view", place)];
  place();

  // The top bar stays usable over the panel, so its two ways out close the panel first: what they open has to show.
  listButton.addEventListener("click", () => {
    const show = state.panelOpen || !state.phoneList;
    actions.setPanelOpen(false);
    actions.setPhoneList(show);
  });
  mainButton.addEventListener("click", () => {
    actions.setPanelOpen(false);
    actions.open(MAIN);
  });
  search.addEventListener("input", () => actions.setQuery(search.value));

  // The on-screen keyboard shrinks the visual viewport, not the page: the frame follows the visual viewport, so the
  // composer at its foot stays above the keyboard and only the conversation gives up height.
  const viewport = window.visualViewport;
  function fit() {
    frame.style.height = `${viewport.height}px`;
    frame.style.transform = viewport.offsetTop ? `translateY(${viewport.offsetTop}px)` : "";
  }
  viewport?.addEventListener("resize", fit);
  viewport?.addEventListener("scroll", fit);
  if (viewport) fit();

  return {
    input: () => composer.querySelector(".composer-input"),
    // Where the skip link lands: the screens, or the panel while it lies over them (they are then inert).
    content: () => (state.panelOpen ? panel : screens),
    destroy() {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      for (const stop of off) stop();
      for (const part of parts) part.destroy();
      frame.remove();
    },
  };
}
