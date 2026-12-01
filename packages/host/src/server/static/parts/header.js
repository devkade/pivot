// The small readouts and controls a shell places in its bars: which Pivot this is, the open view's title, health, the
// tailnet address, the connection, Main's stop button and the panel toggle. Each renders into the box it is given and
// returns `{ destroy() }`.

import { MAIN, sameView, viewKey } from "../state/store.js";
import { buildRows } from "../state/model.js";
import { entriesOfView, ticketOf } from "../state/actions.js";
import { connectionWords, healthSummary } from "../state/status.js";
import { el } from "./transcript.js";

function mounted(node, offs) {
  return {
    destroy() {
      for (const off of offs) off();
      node.remove();
    },
  };
}

/** The instance name and its home, so a dev page is never mistaken for prod: any home but the default is marked. */
export function mountIdentity(box, { store }) {
  const header = el("div", "identity");
  const instance = el("span", "identity-instance");
  const home = el("span", "identity-home");
  header.append(instance, home);
  box.append(header);
  const render = () => {
    const identity = store.state.access?.identity;
    instance.textContent = identity?.instance ?? "";
    home.textContent = identity?.home ?? "";
    header.classList.toggle("non-default-home", identity !== undefined && !identity.defaultHome);
  };
  render();
  return mounted(header, [store.on("access", render)]);
}

/** The open view's name: Main, All or the Ticket's title (a Ticket past the list's page by the read of its own). */
export const titleOf = (state, view) => (view.kind === "main" ? "Main" : view.kind === "all" ? "전체" : ticketOf(state, view)?.title || view.id);

export function mountTitle(box, { store }) {
  const title = el("span", "view-title");
  box.append(title);
  const render = () => {
    title.textContent = titleOf(store.state, store.state.view);
  };
  render();
  return mounted(title, [store.on("view", render), store.on("tickets", render), store.on("ticket", render)]);
}

// One line for the whole board (all ok, or how many need attention); the entries open under it, those not ok first. A
// failed read keeps the last state and says when it was read.
export function mountHealth(box, { store }) {
  const health = el("details", "health");
  const summary = el("summary", "health-summary");
  const list = el("ul", "health-list");
  health.append(summary, list);
  box.append(health);
  // The bar clips what overflows it, so the list is placed over the page, above where its line sits.
  health.addEventListener("toggle", () => {
    if (health.open) list.style.left = `${summary.getBoundingClientRect().left}px`;
  });
  const render = () => {
    const words = healthSummary(store.state.health, Date.now());
    health.hidden = words.label === "";
    health.classList.toggle("attention", words.attention);
    health.classList.toggle("stale", store.state.health.failed);
    summary.textContent = words.label;
    list.replaceChildren(
      ...words.entries.map((entry) => {
        const row = el("li", entry.status === "ok" ? "health-entry" : "health-entry attention");
        row.append(el("span", "health-key", entry.key), el("span", "health-status", entry.status), el("span", "health-detail", entry.detail ?? ""));
        return row;
      }),
    );
  };
  render();
  return mounted(health, [store.on("health", render)]);
}

/** The tailnet address while the door is up, with a copy button. */
export function mountTailnet(box, { store }) {
  const tailnet = el("span", "tailnet");
  box.append(tailnet);
  const render = () => {
    const access = store.state.access;
    tailnet.replaceChildren();
    if (access?.state !== "ready" || !access.url) return;
    const copy = el("button", undefined, "복사");
    copy.type = "button";
    copy.addEventListener("click", () => void navigator.clipboard?.writeText(`${access.url}/`));
    tailnet.append(el("span", undefined, access.url), copy);
  };
  render();
  return mounted(tailnet, [store.on("access", render)]);
}

// Live, reconnecting, or cannot reach Pivot with a Retry; the raw error sits in its own detail, never in the label.
export function mountConnection(box, { store, actions }) {
  const conn = el("span", "conn");
  const text = el("span", "conn-text");
  const detail = el("span", "conn-detail");
  const retry = el("button", "conn-retry", "다시 시도");
  retry.type = "button";
  retry.addEventListener("click", () => actions.reconnect());
  conn.append(el("span", "dot"), text, detail, retry);
  box.append(conn);
  const render = () => {
    const { connected, connFailures, lastEventAt, connDetail } = store.state;
    const words = connectionWords({ connected, failures: connFailures, lastEventAt, detail: connDetail }, Date.now());
    conn.dataset.state = words.state;
    conn.classList.toggle("down", words.state !== "live");
    text.textContent = words.label;
    detail.textContent = words.detail ?? "";
    detail.hidden = words.detail === undefined;
    conn.title = words.detail ?? "";
    retry.hidden = !words.retry;
  };
  render();
  return mounted(conn, [store.on("connection", render)]);
}

/**
 * Main's stop button: shown only while Main's own run works, since nothing else here can be stopped. `withMain`: it sits
 * beside Main's conversation, always in sight; without it, it shows only while Main is the open view.
 */
export function mountStopMain(box, { store, actions }, { withMain = false } = {}) {
  const stop = el("button", "stop-main", "중지");
  stop.type = "button";
  stop.title = "Main의 실행을 중지합니다. 대기 중인 메시지는 그대로 남아 다음에 답합니다.";
  box.append(stop);
  const render = () => {
    stop.hidden = !((withMain || sameView(store.state.view, MAIN)) && buildRows(entriesOfView(store.state, MAIN)).working);
  };
  stop.addEventListener("click", async () => {
    stop.disabled = true;
    await actions.stopMain();
    stop.disabled = false;
  });
  render();
  return mounted(stop, [
    store.on("view", render),
    store.on("conversation", (key) => {
      if (key === viewKey(MAIN)) render();
    }),
  ]);
}

/** The button that opens and closes the panel (Jobs, Models, Extensions); the shell places the panel itself. */
export function mountPanelToggle(box, { store, actions }) {
  const toggle = el("button", "panel-toggle", "\u2630");
  toggle.type = "button";
  toggle.title = "Settings 및 패널 (\u2318. / Ctrl+.)";
  toggle.setAttribute("aria-label", "Settings 및 패널");
  toggle.setAttribute("aria-controls", "panel");
  box.append(toggle);
  const render = () => {
    toggle.setAttribute("aria-expanded", String(store.state.panelOpen));
    toggle.classList.toggle("active", store.state.panelOpen);
  };
  toggle.addEventListener("click", () => actions.setPanelOpen(!store.state.panelOpen));
  render();
  return mounted(toggle, [store.on("panel", render)]);
}
