// The phone shell: one thing on screen at a time. The open conversation fills the screen under a bar with a way back to
// the list; the list of conversations is its own screen; the panel covers both. The parts are the desktop's; this file
// only places them and keeps which screen shows. It never reaches the server: everything goes through the actions.

import { mountComposer } from "../parts/composer.js";
import { mountConversation } from "../parts/conversation.js";
import { mountConnection, mountIdentity, mountPanelToggle, mountStopMain, mountTailnet, mountTitle } from "../parts/header.js";
import { mountPanels } from "../parts/panels.js";
import { mountTicketList } from "../parts/tickets.js";
import { mountUsage } from "../parts/usage.js";
import { el } from "../parts/transcript.js";

export function mountPhone(root, ctx) {
  const { store, actions } = ctx;
  // The phone has no search entry to show or clear a filter with, so a search typed on the desktop does not follow it.
  actions.setQuery("");
  const openView = { of: () => store.state.view };
  const frame = el("div", "frame");
  const topbar = el("header", "topbar");
  const back = el("button", "phone-back", "\u2039");
  back.type = "button";
  back.title = "모든 대화";
  back.setAttribute("aria-label", "모든 대화");
  const main = el("main", "phone-screens");
  const list = el("section", "phone-list");
  list.setAttribute("aria-label", "대화");
  const item = el("section", "phone-item");
  const conversation = el("div", "center-conversation");
  const composer = el("div", "center-composer");
  const panel = el("aside", "panel");
  panel.id = "panel";
  panel.setAttribute("aria-label", "패널");
  // The page's one heading names what is open.
  const heading = el("h1", "phone-heading");
  topbar.append(back, heading);
  item.append(conversation, composer);
  main.append(list, item);
  frame.append(topbar, main, panel);
  root.append(frame);

  // The open item shows first: the URL names it, and a swap from the desktop keeps it in front. The list lies over the
  // item rather than replacing it, so the conversation under it keeps its layout and its reading position.
  const show = (screen) => {
    list.hidden = screen !== "list";
    item.inert = screen === "list";
    back.hidden = screen === "list";
  };
  show("item");

  const parts = [
    mountTitle(heading, ctx),
    mountStopMain(topbar, ctx),
    mountConnection(topbar, ctx),
    mountPanelToggle(topbar, ctx),
    mountIdentity(list, ctx),
    mountTailnet(list, ctx),
    mountTicketList(list, ctx, { onPick: () => show("item") }),
    mountConversation(conversation, ctx, openView),
    mountComposer(composer, ctx, openView),
    mountUsage(composer, ctx, openView),
    mountPanels(panel, ctx),
  ];

  back.addEventListener("click", () => show("list"));
  const placePanel = () => {
    panel.hidden = !store.state.panelOpen;
  };
  const off = store.on("panel", placePanel);
  placePanel();

  return {
    input: () => frame.querySelector(".composer-input"),
    content: () => main,
    destroy() {
      off();
      for (const part of parts) part.destroy();
      frame.remove();
    },
  };
}
