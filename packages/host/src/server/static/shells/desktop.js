// The desktop shell: an editor-like frame, after prototype v15. A title bar (name, search, toggles), an activity bar,
// a collapsible primary sidebar with the Ticket list, a body of tabs, Main in its own sidebar on the other side, a
// bottom panel (Jobs, Models, Extensions) and a status bar. Main's conversation lives only in its sidebar: no tab shows
// it. This file builds the frame, places the parts and keeps the frame's toggles; it never reaches the server.

import { mountComposer } from "../parts/composer.js";
import { mountConversation } from "../parts/conversation.js";
import { mountConnection, mountHealth, mountIdentity, mountStopMain, mountTailnet } from "../parts/header.js";
import { icon } from "../parts/icons.js";
import { mountPanels } from "../parts/panels.js";
import { mountTicketHead } from "../parts/ticket-head.js";
import { mountTicketList } from "../parts/tickets.js";
import { mountUsage } from "../parts/usage.js";
import { el } from "../parts/transcript.js";
import { MAIN } from "../state/store.js";
import { BODY_PANEL_ID, mountTabStrip, tabId } from "./desktop-tabs.js";

// Narrower than this, the primary sidebar and Main's sidebar cannot both sit beside a body wide enough to read and
// write in: 48 px of activity bar, 288 px of sidebar and 380 px of Main leave the body nothing at 721 px.
const NARROW_QUERY = "(max-width: 1099px)";

function region(tag, className, label) {
  const node = el(tag, className);
  node.setAttribute("aria-label", label);
  return node;
}

/** A title-bar toggle: a pressed button for a region that is shown. */
function toggle(className, label, iconName, text) {
  const button = el("button", `tb ${className}`);
  button.type = "button";
  button.title = label;
  if (text === undefined) button.setAttribute("aria-label", label);
  button.append(icon(iconName));
  if (text !== undefined) button.append(el("span", undefined, text));
  return button;
}

export function mountDesktop(root, ctx) {
  const { store, actions } = ctx;
  const { state } = store;
  const frame = el("div", "frame desk");

  // Title bar: the one h1, the instance, the search entry and the toggles.
  const titlebar = region("header", "titlebar", "제목 표시줄");
  const brand = el("h1", "brand", "Pivot");
  const search = el("input", "title-search");
  search.type = "search";
  search.placeholder = "예: 빌드";
  search.setAttribute("aria-label", "Ticket 검색");
  search.value = state.query;
  const toggles = el("div", "tbs");
  const sidebarToggle = toggle("toggle-sidebar", "기본 사이드바", "sidebar");
  const panelToggle = toggle("toggle-panel", "패널: 작업, 모델, Extension (\u2318. / Ctrl+.)", "panel");
  panelToggle.setAttribute("aria-controls", "panel");
  const sideToggle = toggle("toggle-side", "사이드바와 Main 위치 바꾸기", "swap");
  const mainToggle = toggle("toggle-main", "Main 표시 또는 숨기기 (Alt+M)", "main", "Main");
  toggles.append(sidebarToggle, panelToggle, sideToggle, mainToggle);
  titlebar.append(brand);

  const activity = region("nav", "activitybar", "활동 표시줄");
  const ticketsView = el("button", "act");
  ticketsView.type = "button";
  ticketsView.title = "Ticket";
  ticketsView.setAttribute("aria-label", "Ticket");
  ticketsView.append(icon("tickets"));
  activity.append(ticketsView);

  const sidebar = region("aside", "sidebar", "기본 사이드바");
  sidebar.append(el("h2", "side-title", "Ticket"));

  const body = region("main", "body", "본문");
  const tabs = el("div", "body-tabs");
  const tabpanel = el("div", "body-panel");
  tabpanel.id = BODY_PANEL_ID;
  tabpanel.setAttribute("role", "tabpanel");
  const empty = el("div", "body-empty", "Main은 옆에 있습니다. 목록에서 Ticket을 열면 여기에 표시됩니다.");
  const bodyConversation = el("div", "center-conversation");
  const bodyComposer = el("div", "center-composer");
  tabpanel.append(empty, bodyConversation, bodyComposer);
  const bottom = region("section", "bottom-panel", "패널");
  bottom.id = "panel";
  body.append(tabs, tabpanel, bottom);

  const mainbar = region("aside", "mainbar", "Main");
  const mainHead = el("header", "mainbar-head");
  const hideMain = el("button", "tb mainbar-hide");
  hideMain.type = "button";
  hideMain.title = "Main 숨기기 (Alt+M)";
  hideMain.setAttribute("aria-label", "Main 숨기기");
  hideMain.append(icon("close"));
  // Enlarge spreads Main over the body; pressed again it goes back to its sidebar. The tabs stay open underneath.
  const wideMain = el("button", "tb mainbar-wide");
  wideMain.type = "button";
  const wideIcon = el("span", "mainbar-wide-icon");
  wideMain.append(wideIcon, el("span", undefined, "크게 보기"));
  mainHead.append(el("h2", "mainbar-title", "Main"));
  const mainConversation = el("div", "center-conversation");
  const mainComposer = el("div", "center-composer");
  mainbar.append(mainHead, mainConversation, mainComposer);

  const statusbar = region("footer", "statusbar", "상태 표시줄");
  frame.append(titlebar, activity, sidebar, body, mainbar, statusbar);
  root.append(frame);

  // The body shows the open tab; with Main open and no tab chosen it says where to look. Its parts are taken down
  // rather than pointed at Main, so no tab ever draws Main's conversation. This listener is subscribed before the
  // body's parts, so it runs first on a view change.
  let bodyParts;
  const openView = { of: () => state.view };
  function placeBody() {
    const tab = state.view.kind !== "main";
    empty.hidden = tab;
    if (tab) tabpanel.setAttribute("aria-labelledby", tabId(state.view));
    else tabpanel.removeAttribute("aria-labelledby");
    if (tab && bodyParts === undefined) {
      bodyParts = [
        mountTicketHead(bodyConversation, ctx, openView),
        mountConversation(bodyConversation, ctx, openView),
        mountComposer(bodyComposer, ctx, openView),
        mountUsage(bodyComposer, ctx, openView),
      ];
    } else if (!tab && bodyParts !== undefined) {
      for (const part of bodyParts) part.destroy();
      bodyParts = undefined;
    }
  }
  const offView = store.on("view", placeBody);

  const fixedMain = { of: () => MAIN };
  const parts = [
    mountIdentity(titlebar, ctx),
    mountTicketList(sidebar, ctx),
    mountTabStrip(tabs, ctx),
    mountPanels(bottom, ctx),
    mountStopMain(mainHead, ctx, { withMain: true }),
    mountConversation(mainConversation, ctx, fixedMain),
    mountComposer(mainComposer, ctx, fixedMain),
    mountUsage(mainComposer, ctx, fixedMain),
    mountConnection(statusbar, ctx),
    mountHealth(statusbar, ctx),
    mountTailnet(statusbar, ctx),
  ];
  titlebar.append(search, toggles);
  mainHead.append(wideMain, hideMain);
  placeBody();

  // Under NARROW_QUERY the frame has no room for the primary sidebar as a column beside the body and Main: there the
  // sidebar lies over the body when opened (`peek`, this shell's alone) and goes away once something is picked. The
  // person's stored choice for wide windows is left as it was.
  const narrow = matchMedia(NARROW_QUERY);
  let peek = false;
  const sidebarShown = () => (narrow.matches ? peek : !state.sidebarHidden);
  function setSidebarShown(shown) {
    if (!narrow.matches) return actions.setSidebarHidden(!shown);
    peek = shown;
    placeFrame();
  }

  function placeFrame() {
    const shown = sidebarShown();
    const wide = state.mainWide && !state.mainHidden;
    frame.dataset.side = state.sidebarSide;
    frame.dataset.narrow = String(narrow.matches);
    frame.dataset.mainWide = String(wide);
    sidebar.hidden = !shown;
    mainbar.hidden = state.mainHidden;
    // Under an enlarged Main the body keeps its tabs, drafts and reading positions, out of sight and out of reach.
    body.inert = wide;
    bottom.hidden = !state.panelOpen;
    sidebarToggle.setAttribute("aria-pressed", String(shown));
    ticketsView.setAttribute("aria-pressed", String(shown));
    panelToggle.setAttribute("aria-expanded", String(state.panelOpen));
    mainToggle.setAttribute("aria-pressed", String(!state.mainHidden));
    wideMain.setAttribute("aria-pressed", String(wide));
    wideMain.title = wide ? "Main을 사이드바로 되돌리기" : "Main을 본문 위로 넓히기";
    wideIcon.replaceChildren(icon(wide ? "shrink" : "expand"));
    sideToggle.title = state.sidebarSide === "left" ? "사이드바는 오른쪽으로, Main은 왼쪽으로 이동" : "사이드바는 왼쪽으로, Main은 오른쪽으로 이동";
    sideToggle.setAttribute("aria-label", sideToggle.title);
    // Focus never stays inside a region that just went away or went under Main.
    if (state.mainHidden && mainbar.contains(document.activeElement)) mainToggle.focus();
    if (!shown && sidebar.contains(document.activeElement)) sidebarToggle.focus();
    if (wide && body.contains(document.activeElement)) mainComposer.querySelector(".composer-input")?.focus();
  }
  const closePeek = () => {
    if (!peek) return;
    peek = false;
    placeFrame();
  };
  const onNarrow = () => {
    peek = false;
    placeFrame();
  };
  narrow.addEventListener("change", onNarrow);
  const offFrame = [store.on("frame", placeFrame), store.on("panel", placeFrame), store.on("view", closePeek)];
  // Picking from the list closes it, the item already open too.
  sidebar.addEventListener("click", (event) => {
    if (event.target.closest(".nav-item")) closePeek();
  });
  placeFrame();

  sidebarToggle.addEventListener("click", () => setSidebarShown(!sidebarShown()));
  ticketsView.addEventListener("click", () => setSidebarShown(!sidebarShown()));
  panelToggle.addEventListener("click", () => actions.setPanelOpen(!state.panelOpen));
  sideToggle.addEventListener("click", () => actions.setSidebarSide(state.sidebarSide === "left" ? "right" : "left"));
  mainToggle.addEventListener("click", () => actions.setMainHidden(!state.mainHidden));
  hideMain.addEventListener("click", () => actions.setMainHidden(true));
  wideMain.addEventListener("click", () => actions.setMainWide(!state.mainWide));
  search.addEventListener("input", () => {
    actions.setQuery(search.value);
    if (!sidebarShown()) setSidebarShown(true);
  });

  return {
    input: () => (state.view.kind === "main" || state.mainWide ? mainComposer : bodyComposer).querySelector(".composer-input"),
    // Where the skip link lands: the body, or Main while it lies over the body (which is then hidden and inert).
    content: () => (state.mainWide && !state.mainHidden ? mainbar : body),
    destroy() {
      offView();
      narrow.removeEventListener("change", onNarrow);
      for (const off of offFrame) off();
      for (const part of [...(bodyParts ?? []), ...parts]) part.destroy();
      frame.remove();
    },
  };
}
