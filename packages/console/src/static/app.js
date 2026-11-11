// No build step: plain ES modules, loaded by index.html. One `state` object; every render reads it fresh.

import { buildRows, TICKET_SECTION } from "./model.js";
import { el, renderRows } from "./transcript.js";

const els = {
  nav: document.getElementById("navItems"),
  instance: document.getElementById("instance"),
  home: document.getElementById("home"),
  title: document.getElementById("title"),
  health: document.getElementById("health"),
  tailnet: document.getElementById("tailnet"),
  conn: document.getElementById("conn"),
  connText: document.getElementById("connText"),
  scroller: document.getElementById("scroller"),
  rows: document.getElementById("rows"),
  loadOlder: document.getElementById("loadOlder"),
  hints: document.getElementById("hints"),
  working: document.getElementById("working"),
  workingText: document.getElementById("workingText"),
  toBottom: document.getElementById("toBottom"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
  error: document.getElementById("error"),
};

const state = {
  view: { kind: "main" },
  tickets: [],
  // keyed by viewKey(view): { entries: Map<id, entry>, oldest: string|undefined, exhausted: boolean }
  conversations: new Map(),
  sources: [],
  expanded: new Set(),
  connected: true,
  sending: false,
};

const viewKey = (view) => (view.kind === "ticket" ? `ticket:${view.id}` : view.kind);
const conversationParam = (view) => (view.kind === "ticket" ? view.id : "main");
const openTickets = () => state.tickets.filter((ticket) => !["completed", "dropped", "stopped", "faulted", "failed"].includes(ticket.status));

async function api(path, init) {
  const res = await fetch(new URL(path, location.origin), init);
  const body = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(body?.message ?? `request failed: ${res.status}`);
  return body;
}

function setConnected(connected, detail) {
  state.connected = connected;
  els.conn.classList.toggle("down", !connected);
  els.connText.textContent = connected ? "live" : (detail ?? "reconnecting\u2026");
}

function conversationOf(view) {
  const key = viewKey(view);
  let conversation = state.conversations.get(key);
  if (!conversation) {
    conversation = { entries: new Map(), oldest: undefined, exhausted: false };
    state.conversations.set(key, conversation);
  }
  return conversation;
}

function addEntries(view, entries, tag) {
  const conversation = conversationOf(view);
  for (const entry of entries) conversation.entries.set(entry.id, tag ? { ...entry, tag } : entry);
  if (viewKey(state.view) === viewKey(view) || state.view.kind === "all") renderTranscript();
}

function sortedEntries(conversation) {
  return [...conversation.entries.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

function ago(at) {
  if (!at) return "";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 86_400 * 7) return `${Math.floor(seconds / 86_400)}d`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

const STATES = {
  working: { icon: "\u25cf", tone: "working" },
  completed: { icon: "\u2713", tone: "completed" },
  failed: { icon: "\u2717", tone: "failed" },
  faulted: { icon: "\u2717", tone: "failed" },
  attention: { icon: "?", tone: "attention" },
  blocked: { icon: "?", tone: "attention" },
  stopped: { icon: "\u2013", tone: "muted" },
  dropped: { icon: "\u2013", tone: "muted" },
};

function navItem(item) {
  const button = el("button", `nav-item${viewKey(state.view) === viewKey(item) ? " active" : ""}`);
  button.type = "button";
  const state_ = item.status ? (STATES[item.status] ?? { icon: "\u00b7", tone: "muted" }) : undefined;
  button.append(el("span", state_ ? `state ${state_.tone}` : "state", state_ ? state_.icon : ""), el("span", "nav-title", item.label), el("span", "nav-age", item.age ?? ""));
  if (item.status) button.title = `${item.label} \u00b7 ${item.status}`;
  button.addEventListener("click", () => void selectView(item));
  return button;
}

const FINISHED_OPEN_KEY = "pivot.sidebar.finishedOpen";
const finishedOpen = () => localStorage.getItem(FINISHED_OPEN_KEY) === "1";

function ticketNavItem(ticket) {
  return navItem({ kind: "ticket", id: ticket.ticketId, label: ticket.title || ticket.ticketId, status: ticket.status, age: ago(ticket.updatedAt) });
}

function finishedHeader(count, open) {
  const button = el("button", "nav-section nav-section-toggle");
  button.type = "button";
  button.append(el("span", `chevron${open ? " open" : ""}`, "\u203a"), el("span", undefined, `finished (${count})`));
  button.addEventListener("click", () => {
    localStorage.setItem(FINISHED_OPEN_KEY, open ? "0" : "1");
    renderSidebar();
  });
  return button;
}

function renderSidebar() {
  const frag = document.createDocumentFragment();
  frag.append(navItem({ kind: "main", label: "Main" }), navItem({ kind: "all", label: "All" }));
  const inFlight = state.tickets.filter((ticket) => (TICKET_SECTION[ticket.status] ?? "inFlight") === "inFlight");
  const finished = state.tickets.filter((ticket) => TICKET_SECTION[ticket.status] === "finished");
  if (inFlight.length > 0) {
    frag.append(el("div", "nav-section", "in flight"));
    for (const ticket of inFlight) frag.append(ticketNavItem(ticket));
  }
  if (finished.length > 0) {
    const open = finishedOpen();
    frag.append(finishedHeader(finished.length, open));
    if (open) for (const ticket of finished) frag.append(ticketNavItem(ticket));
  }
  els.nav.replaceChildren(frag);
  const selected = state.view.kind === "ticket" ? state.tickets.find((ticket) => ticket.ticketId === state.view.id) : undefined;
  els.title.textContent = state.view.kind === "main" ? "Main" : state.view.kind === "all" ? "All" : (selected?.title || state.view.id);
}

function entriesOfView() {
  if (state.view.kind !== "all") return sortedEntries(conversationOf(state.view));
  const main = sortedEntries(conversationOf({ kind: "main" })).map((entry) => ({ ...entry, tag: "main" }));
  const tickets = openTickets().flatMap((ticket) =>
    sortedEntries(conversationOf({ kind: "ticket", id: ticket.ticketId })).map((entry) => ({ ...entry, tag: `T-${ticket.ticketId}` })),
  );
  return [...main, ...tickets].sort((a, b) => a.at - b.at);
}

function renderTranscript() {
  const box = els.scroller;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const { rows, working } = buildRows(entriesOfView());
  els.rows.replaceChildren(renderRows(rows, state.expanded, toggleSteps));
  const ticket = state.view.kind === "ticket" ? state.tickets.find((item) => item.ticketId === state.view.id) : undefined;
  els.working.hidden = !(working || ticket?.status === "working");
  els.workingText.textContent = working ? "working\u2026" : "the ticket is working\u2026";
  els.loadOlder.hidden = state.view.kind === "all" || conversationOf(state.view).exhausted;
  if (atBottom) scrollToBottom();
  updateToBottom();
}

function toggleSteps(id) {
  if (state.expanded.has(id)) state.expanded.delete(id);
  else state.expanded.add(id);
  renderTranscript();
}

function scrollToBottom() {
  els.scroller.scrollTop = els.scroller.scrollHeight;
}

function updateToBottom() {
  const box = els.scroller;
  els.toBottom.hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
}

async function loadOlder() {
  if (state.view.kind === "all") return;
  const view = state.view;
  const conversation = conversationOf(view);
  if (conversation.exhausted) return;
  const page = await api(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}${conversation.oldest ? `&before=${encodeURIComponent(conversation.oldest)}` : ""}`);
  addEntries(view, page.items);
  conversation.oldest = page.next;
  if (page.next === undefined) conversation.exhausted = true;
  renderTranscript();
}

function closeSources() {
  for (const source of state.sources) source.close();
  state.sources = [];
}

const RETRY_MS = 2000;

// EventSource gives up for good on a non-200 (Pivot down: 503), and a reopened follow may join a shared one that
// skips the gap, so every (re)open first merges the newest history page, then follows after its newest id.
function followConversation(view, tag) {
  const holder = {
    source: undefined,
    closed: false,
    close() {
      this.closed = true;
      this.source?.close();
    },
  };
  state.sources.push(holder);
  const open = async () => {
    if (holder.closed) return;
    try {
      const page = await api(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}`);
      addEntries(view, page.items, tag);
      const conversation = conversationOf(view);
      if (conversation.oldest === undefined && !conversation.exhausted) conversation.oldest = page.next;
      if (page.next === undefined) conversation.exhausted = true;
    } catch (error) {
      if (holder.closed) return;
      setConnected(false, error.message ?? String(error));
      setTimeout(() => void open(), RETRY_MS);
      return;
    }
    if (holder.closed) return;
    const newest = sortedEntries(conversationOf(view)).at(-1)?.id;
    const source = new EventSource(`/api/follow?conversation=${encodeURIComponent(conversationParam(view))}${newest ? `&after=${encodeURIComponent(newest)}` : ""}`);
    holder.source = source;
    source.onopen = () => setConnected(true);
    source.onmessage = (event) => {
      const payload = JSON.parse(event.data);
      if (payload.type !== "entries") return;
      addEntries(view, payload.entries, tag);
      if (view.kind === "main" && payload.entries.length > 0) void refreshTickets();
    };
    source.onerror = () => {
      source.close();
      // Leaving a view closes its follow, and the browser reports that as an error: it is not a lost connection.
      if (holder.closed) return;
      setConnected(false);
      setTimeout(() => void open(), RETRY_MS);
    };
  };
  void open();
}

async function refreshTickets() {
  try {
    const page = await api("/api/tickets");
    state.tickets = page.items;
    renderSidebar();
  } catch (error) {
    setConnected(false, error.message ?? String(error));
  }
}

async function refreshHealth() {
  try {
    const { entries } = await api("/api/health");
    els.health.textContent = entries.map((entry) => `${entry.key}: ${entry.status}`).join("  \u2022  ");
  } catch {
    els.health.textContent = "health unavailable";
  }
}

// Shows which Pivot this console is attached to, so a dev page is never mistaken for prod: the instance name in the
// header, the document title, and (for any PIVOT_HOME other than the default) an amber accent class.
function renderIdentity(identity) {
  if (!identity) return;
  document.title = `Pivot \u00b7 ${identity.instance}`;
  els.instance.textContent = identity.instance;
  els.home.textContent = identity.home;
  document.body.classList.toggle("non-default-home", !identity.defaultHome);
}

async function refreshAccess() {
  let access;
  try {
    access = await api("/api/access");
  } catch {
    return;
  }
  renderIdentity(access.identity);
  els.tailnet.replaceChildren();
  if (access.state !== "ready" || !access.url) return;
  const copy = el("button", undefined, "copy");
  copy.type = "button";
  copy.addEventListener("click", () => void navigator.clipboard?.writeText(`${access.url}/`));
  els.tailnet.append(el("span", undefined, access.url), copy);
}

const draftKey = (view) => `pivot.draft.${viewKey(view)}`;

function loadDraft() {
  els.input.value = localStorage.getItem(draftKey(state.view)) ?? "";
  autosize();
}

function autosize() {
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(els.input.scrollHeight, 320)}px`;
}

async function selectView(view) {
  state.view = view;
  closeSources();
  state.expanded.clear();
  renderSidebar();
  renderTranscript();
  loadDraft();
  els.input.placeholder = view.kind === "ticket" ? `Message Main about this ticket` : "Message Main";
  // A message sent from a Ticket view still goes to Main, prefixed; say so instead of letting the operator guess.
  els.hints.textContent = view.kind === "ticket" ? `\u21b5 send \u00b7 \u21e7\u21b5 newline \u00b7 as [re: ticket ${view.id}]` : "\u21b5 send \u00b7 \u21e7\u21b5 newline";
  const views = view.kind === "all" ? [{ kind: "main" }, ...openTickets().map((ticket) => ({ kind: "ticket", id: ticket.ticketId }))] : [view];
  for (const each of views) followConversation(each, view.kind === "all" ? (each.kind === "main" ? "main" : `T-${each.id}`) : undefined);
  scrollToBottom();
}

els.loadOlder.addEventListener("click", () => void loadOlder());
els.toBottom.addEventListener("click", () => scrollToBottom());
els.scroller.addEventListener("scroll", updateToBottom);
els.input.addEventListener("input", () => {
  autosize();
  localStorage.setItem(draftKey(state.view), els.input.value);
});

// The copy button of a code block lives in rendered markdown, so one delegated listener serves every block.
els.rows.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-copy]");
  if (!button) return;
  const code = button.parentElement?.querySelector("code");
  if (!code) return;
  void navigator.clipboard?.writeText(code.textContent ?? "");
  button.textContent = "copied";
  setTimeout(() => void (button.textContent = "copy"), 1200);
});

els.composer.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = els.input.value.trim();
  if (!text || state.sending) return;
  state.sending = true;
  els.send.disabled = true;
  els.send.classList.add("sending");
  els.input.readOnly = true;
  els.error.textContent = "";
  try {
    const body = { text, clientMessageId: crypto.randomUUID() };
    if (state.view.kind === "ticket") body.ticketId = state.view.id;
    await api("/api/say", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    els.input.value = "";
    localStorage.removeItem(draftKey(state.view));
    autosize();
    scrollToBottom();
  } catch (error) {
    els.error.textContent = error.message ?? String(error);
  } finally {
    state.sending = false;
    els.send.disabled = false;
    els.send.classList.remove("sending");
    els.input.readOnly = false;
    els.input.focus();
  }
});

els.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    els.composer.requestSubmit();
  }
});

window.addEventListener("focus", () => void refreshTickets());

await refreshTickets();
await refreshHealth();
await refreshAccess();
setInterval(() => void refreshHealth(), 30_000);
setInterval(() => renderSidebar(), 30_000);
await selectView({ kind: "main" });
