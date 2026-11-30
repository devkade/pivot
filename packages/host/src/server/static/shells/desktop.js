// The desktop shell: where each part sits on a wide screen, and nothing else. A sidebar of conversations on the left,
// the open conversation in the middle under a bar of readouts, the panel (Jobs, Models, Extensions) on the right. The
// parts render themselves; this file only builds the frame, places them and shows or hides the panel. It never reaches
// the server: everything goes through the actions it hands to the parts.

import { mountComposer } from "../parts/composer.js";
import { mountConversation } from "../parts/conversation.js";
import { mountConnection, mountHealth, mountIdentity, mountPanelToggle, mountStopMain, mountTailnet, mountTitle } from "../parts/header.js";
import { mountPanels } from "../parts/panels.js";
import { mountTicketList } from "../parts/tickets.js";
import { mountUsage } from "../parts/usage.js";
import { el } from "../parts/transcript.js";

export function mountDesktop(root, ctx) {
  const { store } = ctx;
  const openView = { of: () => store.state.view };
  const frame = el("div", "frame");
  const sidebar = el("aside", "sidebar");
  sidebar.setAttribute("aria-label", "Conversations");
  const main = el("main", "center");
  const topbar = el("header", "topbar");
  const conversation = el("div", "center-conversation");
  const composer = el("div", "center-composer");
  const panel = el("aside", "panel");
  panel.id = "panel";
  panel.setAttribute("aria-label", "Panels");
  main.append(topbar, conversation, composer);
  frame.append(sidebar, main, panel);
  root.append(frame);

  const parts = [
    mountIdentity(sidebar, ctx),
    mountTicketList(sidebar, ctx),
    mountTitle(topbar, ctx),
    mountHealth(topbar, ctx),
    mountTailnet(topbar, ctx),
    mountStopMain(topbar, ctx),
    mountConnection(topbar, ctx),
    mountPanelToggle(topbar, ctx),
    mountConversation(conversation, ctx, openView),
    mountComposer(composer, ctx, openView),
    mountUsage(composer, ctx, openView),
    mountPanels(panel, ctx),
  ];

  const placePanel = () => {
    panel.hidden = !store.state.panelOpen;
  };
  const off = store.on("panel", placePanel);
  placePanel();

  return {
    /** The control focus returns to when nothing else had it. */
    input: () => frame.querySelector(".composer-input"),
    destroy() {
      off();
      for (const part of parts) part.destroy();
      frame.remove();
    },
  };
}
