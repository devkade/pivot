// No build step: plain ES modules, loaded by index.html. One `state` object; every render reads it fresh.

import { buildRows, cacheHitRate, contextTone, contextUsePercent, defaultLevel, formatContext, formatCost, formatPrice, formatUsage, nextLevel, shortModel, TICKET_SECTION, toggleFold } from "./model.js";
import { el, renderRows } from "./transcript.js";
import { mountExtensions } from "./extensions.js";
import { documentTitle, formatViewHash, parseViewHash } from "./view-url.js";
import { mountJobs } from "./jobs.js";
import { mountModels } from "./models.js";
import { isSheetKey, modKey, renderShortcuts } from "./shortcuts.js";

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
  targetChip: document.getElementById("targetChip"),
  working: document.getElementById("working"),
  workingText: document.getElementById("workingText"),
  stopMain: document.getElementById("stopMain"),
  toBottom: document.getElementById("toBottom"),
  agentBar: document.getElementById("agentBar"),
  modelToggle: document.getElementById("modelToggle"),
  modelPicker: document.getElementById("modelPicker"),
  thinkingToggle: document.getElementById("thinkingToggle"),
  thinkingPicker: document.getElementById("thinkingPicker"),
  agentModels: document.getElementById("agentModels"),
  agentLevels: document.getElementById("agentLevels"),
  status: document.getElementById("status"),
  panel: document.getElementById("panel"),
  panelTabs: document.getElementById("panelTabs"),
  panelBody: document.getElementById("panelBody"),
  panelToggle: document.getElementById("panelToggle"),
  panelClose: document.getElementById("panelClose"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
  error: document.getElementById("error"),
  shortcuts: document.getElementById("shortcuts"),
  shortcutsQuery: document.getElementById("shortcutsQuery"),
  shortcutsList: document.getElementById("shortcutsList"),
};

// Where the right panel's open state lives between visits.
const PANEL_OPEN_KEY = "pivot.panel.open";
// Which role a conversation's entries belong to; the All view mixes both, so the role travels on the entry.
const roleOfView = (view) => (view.kind === "main" ? "main" : "executor");
// At most this many manual expansions are remembered; the oldest go first, so a long session cannot grow without end.
const OVERRIDE_MAX = 200;

const state = {
  // The open view; the URL fragment names it too (`syncUrl`), so a reload and Back return to it.
  view: { kind: "main" },
  tickets: [],
  // keyed by viewKey(view): { entries: Map<id, entry>, oldest: string|undefined, exhausted: boolean, loaded: boolean }
  conversations: new Map(),
  sources: [],
  // Rows a person opened by hand, keyed `<viewKey>:<rowId>`, kept across a view switch within the session (a fold
  // that undid itself on every switch is what this replaces).
  rowOverrides: new Map(),
  // Cards and thoughts inside runs opened or shut by hand (`cardsFor`), kept the same way.
  cardOpen: new Map(),
  connected: true,
  sending: false,
  // "ticket": the composer reaches the shown Ticket's Executor through /api/deliver. "main": it reaches Main,
  // through /api/say (with ticketId when the view is a Ticket, so Main answers in that Ticket's own thread). Only a
  // Ticket view offers the choice.
  target: "main",
  // { settings, catalogue } for the shown conversation, from GET /api/agents; undefined on the All view.
  agent: undefined,
  // "model" | "thinking" | undefined: at most one popover open at a time, each anchored to its own toggle button.
  openPicker: undefined,
  // The right panel (settings and visualization; Ultimate's `panels` region). Its open state is the person's, kept
  // between visits; the left sidebar holds the sessions and nothing else.
  panelOpen: localStorage.getItem(PANEL_OPEN_KEY) === "1",
  // The Pivot this page is attached to, from GET /api/access; it ends the document title.
  instance: undefined,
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
    conversation = { entries: new Map(), oldest: undefined, exhausted: false, loaded: false, error: undefined };
    state.conversations.set(key, conversation);
  }
  return conversation;
}

function addEntries(view, entries, tag) {
  const conversation = conversationOf(view);
  conversation.loaded = true;
  conversation.error = undefined;
  for (const entry of entries) conversation.entries.set(entry.id, { ...entry, role: roleOfView(view), ...(tag ? { tag } : {}) });
  if (viewKey(state.view) === viewKey(view) || state.view.kind === "all") {
    renderTranscript();
    if (viewKey(state.view) === viewKey(view)) renderStatus();
  }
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
  renderTitle();
}

// The header and the document title name the open view; the document title also names the instance, so a tab list
// tells a dev page from prod and one Ticket from another.
function renderTitle() {
  const selected = state.view.kind === "ticket" ? state.tickets.find((ticket) => ticket.ticketId === state.view.id) : undefined;
  const label = state.view.kind === "main" ? "Main" : state.view.kind === "all" ? "All" : (selected?.title || state.view.id);
  els.title.textContent = label;
  document.title = documentTitle(label, state.instance);
}

function entriesOfView() {
  if (state.view.kind !== "all") return sortedEntries(conversationOf(state.view));
  const main = sortedEntries(conversationOf({ kind: "main" })).map((entry) => ({ ...entry, tag: "main", role: "main" }));
  const tickets = openTickets().flatMap((ticket) =>
    sortedEntries(conversationOf({ kind: "ticket", id: ticket.ticketId })).map((entry) => ({ ...entry, tag: `T-${ticket.ticketId}`, role: "executor" })),
  );
  return [...main, ...tickets].sort((a, b) => a.at - b.at);
}

// The shown view's row overrides, as the plain `Map<rowId, level>` the renderer reads.

function overridesFor(view) {
  const prefix = `${viewKey(view)}:`;
  const out = new Map();
  for (const [key, level] of state.rowOverrides) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), level);
  return out;
}

// The cards and thoughts inside runs a person opened or shut by hand, keyed `<viewKey>:<itemId>`, so a redraw on the
// next streamed entry draws them as they were left. Same bound as the row overrides.
function cardsFor(view) {
  const prefix = `${viewKey(view)}:`;
  const out = new Map();
  for (const [key, open] of state.cardOpen) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), open);
  return out;
}

function rememberCard(itemId, open) {
  const key = `${viewKey(state.view)}:${itemId}`;
  state.cardOpen.delete(key);
  state.cardOpen.set(key, open);
  while (state.cardOpen.size > OVERRIDE_MAX) state.cardOpen.delete(state.cardOpen.keys().next().value);
}

const rowSelector = (key) => `[data-row-key="${key}"]`;

// Why the transcript is empty: it is loading, it is empty, or it could not be read. A blank page saying none of these
// is the state this replaces.
function placeholder() {
  const conversation = conversationOf(state.view.kind === "all" ? { kind: "main" } : state.view);
  if (conversation.error !== undefined) {
    const node = el("div", "placeholder placeholder-error");
    node.append(el("div", undefined, `could not load this conversation: ${conversation.error}`), el("div", "placeholder-note", "retrying…"));
    return node;
  }
  // A Ticket with no Executor conversation yet is not an error: the Executor is created on its first message.
  if (state.view.kind === "ticket" && !conversation.loaded) return el("div", "placeholder", "no Executor conversation yet");
  return el("div", "placeholder", conversation.loaded ? "no entries yet" : "loading…");
}

/** Draws the transcript. `options.keepRow` is a row id whose place on screen must not move (a row just opened or
 * closed), so a fold never scrolls the line the person was reading out from under them. */
function renderTranscript(options = {}) {
  const box = els.scroller;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const before = options.keepRow === undefined ? undefined : els.rows.querySelector(rowSelector(options.keepRow))?.getBoundingClientRect().top;
  const { rows, working, runningRowId } = buildRows(entriesOfView());
  els.rows.replaceChildren(renderRows(rows, { overrides: overridesFor(state.view), cards: cardsFor(state.view), runningRowId, onToggle: toggleRow, onCard: rememberCard }));
  if (rows.length === 0) els.rows.append(placeholder());
  const after = options.keepRow === undefined ? undefined : els.rows.querySelector(rowSelector(options.keepRow))?.getBoundingClientRect().top;
  if (before !== undefined && after !== undefined) box.scrollTop += after - before;
  else if (atBottom) scrollToBottom();
  const ticket = state.view.kind === "ticket" ? state.tickets.find((item) => item.ticketId === state.view.id) : undefined;
  // Only a tool call with no result is work in progress, and the model says which run that is: a run that ended is
  // never drawn as running.
  els.working.hidden = !(working || ticket?.status === "working");
  els.workingText.textContent = working ? "working…" : "the ticket is working…";
  // Only Main's own run can be stopped from here, and only while it runs; a Ticket is stopped with stop_ticket.
  els.stopMain.hidden = !(working && state.view.kind === "main");
  els.loadOlder.hidden = state.view.kind === "all" || conversationOf(state.view).exhausted;
  updateToBottom();
}

/** One row's own line opens it or shuts it (`toggleFold`). Landing on the default drops the override, so a row the
 * person put back is governed by the policy again. */
function toggleRow(rowKey, role, kind) {
  const key = `${viewKey(state.view)}:${rowKey}`;
  const base = defaultLevel(kind === "thought" ? "thought" : "steps", role);
  const current = state.rowOverrides.get(key) ?? base;
  const next = toggleFold(current);
  if (next === base) state.rowOverrides.delete(key);
  else state.rowOverrides.set(key, next);
  while (state.rowOverrides.size > OVERRIDE_MAX) state.rowOverrides.delete(state.rowOverrides.keys().next().value);
  renderTranscript({ keepRow: rowKey });
}

function newestAssistant(view) {
  return [...sortedEntries(conversationOf(view))].reverse().find((entry) => entry.kind === "assistant");
}

// The newest assistant response's tokens, cache rate, cost and context use, for the conversation now shown. Hidden
// on the All view: there is no one conversation to read it from.
function renderStatus() {
  const box = els.status;
  if (state.view.kind === "all") {
    box.hidden = true;
    return;
  }
  const entry = newestAssistant(state.view);
  if (!entry?.usage) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  const { usage } = entry;
  const hit = cacheHitRate(usage);
  const contextWindow = state.agent?.catalogue.items.find((item) => `${item.provider}/${item.model}` === entry.model)?.contextWindow;
  const ctx = contextUsePercent(usage, contextWindow);
  const parts = [el("span", undefined, formatUsage(usage)), el("span", undefined, `${hit.toFixed(1)}% hit`), el("span", undefined, formatCost(usage.cost))];
  if (ctx !== undefined) parts.push(el("span", contextTone(ctx), formatContext(ctx, contextWindow)));
  box.append(...parts);
  box.title = [
    `${shortModel(entry.model)} \u00b7 thinking ${entry.thinkingLevel ?? "off"}`,
    `input ${usage.input} \u00b7 output ${usage.output} \u00b7 cache read ${usage.cacheRead} \u00b7 cache write ${usage.cacheWrite}`,
    `${hit.toFixed(1)}% cache hit \u00b7 cost $${usage.cost.toFixed(4)}`,
    ...(ctx === undefined ? [] : [`${ctx.toFixed(1)}% of ${contextWindow.toLocaleString()} tokens`]),
  ].join("\n");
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
      conversationOf(view).error = error.message ?? String(error);
      setConnected(false, error.message ?? String(error));
      if (viewKey(state.view) === viewKey(view)) renderTranscript();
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
  state.instance = identity.instance;
  renderTitle();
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

// The model this conversation runs now, read from the catalogue by (provider, model) rather than carried as its own
// object: a conversation's settings can name a model its provider has since dropped, and the catalogue is the one
// place that still knows a kept model's window, price and levels.
function currentCatalogueModel() {
  const { settings, catalogue } = state.agent ?? {};
  return catalogue?.items.find((item) => item.provider === settings?.model?.provider && item.model === settings?.model?.model);
}

// Grouped by provider, each row showing the window and the price per million tokens, the conversation's own model
// marked current. No search box: the catalogue already lists only models Pi holds a credential for, so there is
// nothing to search past. No login dialog either: Pi owns logins, this picker only reads its catalogue. A model the
// catalogue stopped listing cannot be marked here; the closed control still names it, from the conversation's own
// settings.
function renderModelPicker() {
  const { settings, catalogue } = state.agent ?? {};
  els.agentModels.replaceChildren();
  if (!catalogue) return;
  const byProvider = new Map();
  for (const item of catalogue.items) byProvider.set(item.provider, [...(byProvider.get(item.provider) ?? []), item]);
  for (const [provider, items] of byProvider) {
    els.agentModels.append(el("div", "agent-group", provider));
    for (const item of items) {
      const current = settings?.model?.provider === item.provider && settings?.model?.model === item.model;
      const row = el("button", `agent-row${current ? " current" : ""}`);
      row.type = "button";
      const meta = el("span", "agent-row-meta", "");
      meta.append(el("span", undefined, `${item.contextWindow.toLocaleString()} ctx`), el("span", undefined, formatPrice(item.cost)));
      row.append(el("span", undefined, item.model), meta);
      row.addEventListener("click", () => void applyAgentChange({ model: { provider: item.provider, model: item.model } }));
      els.agentModels.append(row);
    }
  }
}

// The current model's own levels, nothing more: a model with no levels beyond "off" offers an empty list and the
// thinking control stays a plain readout.
function renderThinkingPicker() {
  const { settings } = state.agent ?? {};
  els.agentLevels.replaceChildren();
  for (const level of currentCatalogueModel()?.thinkingLevels ?? []) {
    const button = el("button", `agent-row${settings?.thinkingLevel === level ? " current" : ""}`, level);
    button.type = "button";
    button.addEventListener("click", () => void applyAgentChange({ thinkingLevel: level }));
    els.agentLevels.append(button);
  }
}

function renderAgentBar() {
  if (state.view.kind === "all" || !state.agent) {
    els.agentBar.hidden = true;
    return;
  }
  els.agentBar.hidden = false;
  const { settings } = state.agent;
  els.modelToggle.textContent = settings?.model ? `(${settings.model.provider}) ${settings.model.model}` : "default model";
  els.thinkingToggle.textContent = settings?.thinkingLevel ?? "off";
  els.modelPicker.hidden = state.openPicker !== "model";
  els.thinkingPicker.hidden = state.openPicker !== "thinking";
}

// A click outside either control closes whichever is open. One listener for both, attached only while something is
// open and removed the moment nothing is, so it never piles up or outlives a view switch.
function onOutsidePointerdown(event) {
  if (els.agentBar.contains(event.target)) return;
  setOpenPicker(undefined);
}

function setOpenPicker(which) {
  const was = state.openPicker !== undefined;
  state.openPicker = which;
  const is = which !== undefined;
  if (is && !was) document.addEventListener("pointerdown", onOutsidePointerdown);
  if (!is && was) document.removeEventListener("pointerdown", onOutsidePointerdown);
  renderAgentBar();
}

// Refreshed from the host's answer, never assumed: a level the model does not support comes back clamped.
// Main's model and thinking level are the host's settings, not one conversation's: they go through /api/models into the
// settings file, so a restart keeps the choice (a start applies `models.main` over whatever Durable stored). A Ticket's
// pick stays its own period's, which is what a start phase sets and a seal clears.
async function applyAgentChange(change) {
  const forMain = state.view.kind === "main";
  try {
    if (forMain) {
      const model = change.model ?? state.agent?.settings?.model;
      if (!model) throw new Error("this conversation has no model to change");
      await api("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "main", model, ...(change.thinkingLevel === undefined ? {} : { thinkingLevel: change.thinkingLevel }) }),
      });
    } else {
      const settings = await api("/api/agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversation: conversationParam(state.view), ...change }),
      });
      state.agent = { ...state.agent, settings };
    }
  } catch (error) {
    els.error.textContent = error.message ?? String(error);
  }
  setOpenPicker(undefined);
  if (forMain) await refreshAgent();
  else {
    renderModelPicker();
    renderThinkingPicker();
    renderStatus();
  }
  // The Models view names the same choice; a change made from the toolbar is not left looking absent there.
  if (state.panelOpen) void refreshPanel();
}

async function refreshAgent() {
  if (state.view.kind === "all") {
    state.agent = undefined;
    renderAgentBar();
    renderModelPicker();
    renderThinkingPicker();
    return;
  }
  try {
    state.agent = await api(`/api/agents?conversation=${encodeURIComponent(conversationParam(state.view))}`);
  } catch (error) {
    state.agent = undefined;
    setConnected(false, error.message ?? String(error));
  }
  renderAgentBar();
  renderModelPicker();
  renderThinkingPicker();
  renderStatus();
}

// The shortcuts sheet: Cmd+Shift+/ (Ctrl+Shift+/ off a Mac) or the hint under the input opens it, the same key, Esc or a
// click outside closes it. Focus goes back to where it was, the input when nothing else had it.
let focusBeforeSheet;
function setShortcutsOpen(open) {
  if (open === !els.shortcuts.hidden) return;
  els.shortcuts.hidden = !open;
  if (open) {
    focusBeforeSheet = document.activeElement;
    els.shortcutsQuery.value = "";
    renderShortcuts(els.shortcutsList, "");
    els.shortcutsQuery.focus();
  } else {
    (focusBeforeSheet instanceof HTMLElement && focusBeforeSheet !== document.body ? focusBeforeSheet : els.input).focus();
  }
}
els.shortcutsQuery.addEventListener("input", () => renderShortcuts(els.shortcutsList, els.shortcutsQuery.value));
els.shortcuts.addEventListener("pointerdown", (event) => {
  if (event.target === els.shortcuts) setShortcutsOpen(false);
});
els.hints.addEventListener("click", () => setShortcutsOpen(true));

// Escape closes whichever popover is open, same as a click outside it. Shift+Tab cycles the shown conversation's
// thinking level, like Pi; the browser's own focus shift is prevented only when there is a level to cycle to.
document.addEventListener("keydown", (event) => {
  if (isSheetKey(event)) {
    event.preventDefault();
    setShortcutsOpen(els.shortcuts.hidden);
    return;
  }
  if (!els.shortcuts.hidden) {
    if (event.key === "Escape") {
      event.preventDefault();
      setShortcutsOpen(false);
    }
    return;
  }
  if (event.key === "Escape") {
    if (state.openPicker !== undefined) {
      event.preventDefault();
      setOpenPicker(undefined);
      return;
    }
    if (state.panelOpen && event.target === document.body) {
      event.preventDefault();
      setPanelOpen(false);
    }
    return;
  }
  // ⌘. / Ctrl+. toggles the panel, the key Ultimate uses for its right-hand region.
  if (event.key === "." && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    setPanelOpen(!state.panelOpen);
    return;
  }
  if (event.key !== "Tab" || !event.shiftKey || state.view.kind === "all" || !state.agent) return;
  const next = nextLevel(currentCatalogueModel()?.thinkingLevels, state.agent.settings?.thinkingLevel ?? "off");
  if (next === undefined) return;
  event.preventDefault();
  void applyAgentChange({ thinkingLevel: next });
});

// The one control that can put text in the wrong place: the chip and the hint both name where it goes.
function renderComposerMeta() {
  const ticket = state.view.kind === "ticket";
  els.targetChip.hidden = !ticket;
  if (ticket) els.targetChip.textContent = state.target === "ticket" ? "\u2192 Main" : "\u2192 this ticket";
  const destination = !ticket ? "to Main" : state.target === "ticket" ? "to this ticket" : "to Main";
  // The rest of the keys live in the shortcuts sheet; the hint names its key and opens it on a click.
  els.hints.textContent = `\u21b5 send ${destination} \u00b7 ${modKey()}\u21e7/ shortcuts`;
  els.input.placeholder = !ticket ? "Message Main" : state.target === "ticket" ? "Message this ticket's Executor" : "Message Main about this ticket";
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

// The right panel's sections, one tab each. Each owns its own markup inside #panelBody and returns a refresh; the shell
// only shows, hides and keeps them current, so a visualization can sit beside the settings without touching this file.
//
// One section is shown at a time and read from the host when its tab is chosen (and on every open): the tabs keep a
// person's place in a long section, and a section nobody is looking at no longer asks for its list.
const PANEL_SECTIONS = [
  { id: "jobs", label: "Jobs", mount: (box) => mountJobs(box, api) },
  { id: "models", label: "Models", mount: (box) => mountModels(box, api) },
  { id: "extensions", label: "Extensions", mount: (box) => mountExtensions(box, api) },
];
const PANEL_TAB_KEY = "pivot.panel.tab";
const panelSections = PANEL_SECTIONS.map((section) => {
  const box = document.createElement("section");
  box.className = "panel-section";
  box.id = `panel-${section.id}`;
  box.setAttribute("role", "tabpanel");
  box.setAttribute("aria-labelledby", `panel-tab-${section.id}`);
  els.panelBody.append(box);
  return { id: section.id, label: section.label, box, refresh: section.mount(box) };
});
// The tab from the last visit, or the first when nothing (or a tab since removed) was remembered.
const panelTab = (id) => panelSections.find((section) => section.id === id) ?? panelSections[0];
state.panelTab = panelTab(localStorage.getItem(PANEL_TAB_KEY) ?? "").id;

/** Draws the tab strip and shows only the chosen section. */
function renderPanelTabs() {
  els.panelTabs.replaceChildren(...panelSections.map((section) => {
    const tab = el("button", `panel-tab${state.panelTab === section.id ? " active" : ""}`, section.label);
    tab.type = "button";
    tab.id = `panel-tab-${section.id}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(state.panelTab === section.id));
    tab.addEventListener("click", () => selectPanelTab(section.id));
    return tab;
  }));
  for (const section of panelSections) section.box.hidden = section.id !== state.panelTab;
}

function selectPanelTab(id) {
  const chosen = panelTab(id).id;
  if (chosen === state.panelTab) return;
  state.panelTab = chosen;
  localStorage.setItem(PANEL_TAB_KEY, chosen);
  renderPanelTabs();
  void refreshPanel();
}

function applyPanelState() {
  els.panel.hidden = !state.panelOpen;
  els.panelToggle.setAttribute("aria-expanded", String(state.panelOpen));
  els.panelToggle.classList.toggle("active", state.panelOpen);
}

const setPanelOpen = (open) => {
  state.panelOpen = open;
  localStorage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
  applyPanelState();
  if (open) void refreshPanel();
};

async function refreshPanel() {
  if (!state.panelOpen) return;
  renderPanelTabs();
  await panelSections.find((section) => section.id === state.panelTab)?.refresh();
}

// Writes the open view into the URL fragment. A switch the person made pushes a history entry, so Back returns to the
// previous view; `replace` rewrites the current one instead, for a view the URL already named or one that fell back to
// Main. A pushed fragment fires `hashchange`, which then finds the view already open.
function syncUrl(view, replace) {
  const hash = formatViewHash(view);
  if (location.hash === hash) return;
  if (replace) history.replaceState(null, "", hash);
  else location.hash = hash;
}

// Whether the console's latest Ticket list contains this view. Other views do not depend on that list.
const isKnownView = (view) => view.kind !== "ticket" || state.tickets.some((ticket) => ticket.ticketId === view.id);

// Back, Forward, an edited or pasted fragment: open the view it names. An id missing from the list can be a Ticket
// made since the last read. Check once, and do not replace a newer location when the read finishes.
async function selectUrlView() {
  const hash = location.hash;
  const view = parseViewHash(hash);
  if (!isKnownView(view)) await refreshTickets();
  if (location.hash !== hash) return;
  const next = isKnownView(view) ? view : { kind: "main" };
  if (viewKey(next) === viewKey(state.view)) syncUrl(next, true);
  else await selectView(next, { replace: true });
}

async function selectView(view, { replace = false } = {}) {
  state.view = view;
  syncUrl(view, replace);
  // A Ticket view defaults to its own Executor: the route straight to Main stays one click away through the target chip.
  state.target = view.kind === "ticket" ? "ticket" : "main";
  setOpenPicker(undefined);
  closeSources();
  els.error.textContent = "";
  renderSidebar();
  renderTranscript();
  renderStatus();
  loadDraft();
  renderComposerMeta();
  void refreshAgent();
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
els.targetChip.addEventListener("click", () => {
  state.target = state.target === "ticket" ? "main" : "ticket";
  renderComposerMeta();
});
els.stopMain.addEventListener("click", () => {
  els.stopMain.disabled = true;
  void api("/api/abort", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target: "main" }) })
    .catch((failure) => (els.error.textContent = failure.message ?? String(failure)))
    .finally(() => (els.stopMain.disabled = false));
});
els.panelToggle.addEventListener("click", () => setPanelOpen(!state.panelOpen));
els.panelClose.addEventListener("click", () => setPanelOpen(false));
els.modelToggle.addEventListener("click", () => setOpenPicker(state.openPicker === "model" ? undefined : "model"));
els.thinkingToggle.addEventListener("click", () => setOpenPicker(state.openPicker === "thinking" ? undefined : "thinking"));

// The copy button of a code block lives in rendered markdown, so one delegated listener serves every block.
els.rows.addEventListener("click", (event) => {
  const button = event.target.closest?.("[data-copy]");
  if (!button) return;
  const code = button.parentElement?.querySelector("code");
  if (!code) return;
  void navigator.clipboard?.writeText(code.textContent ?? "");
  button.textContent = "copied";
  setTimeout(() => {
    button.textContent = "copy";
  }, 1200);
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
    if (state.view.kind === "ticket" && state.target === "ticket") {
      await api("/api/deliver", {
        method: "POST",
        body: JSON.stringify({ ticketId: state.view.id, text, clientMessageId: crypto.randomUUID() }),
        headers: { "content-type": "application/json" },
      });
    } else {
      const body = { text, clientMessageId: crypto.randomUUID() };
      if (state.view.kind === "ticket") body.ticketId = state.view.id;
      await api("/api/say", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    }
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

applyPanelState();
await refreshTickets();
await refreshHealth();
await refreshAccess();
setInterval(() => void refreshHealth(), 30_000);
setInterval(() => renderSidebar(), 30_000);
const initialView = parseViewHash(location.hash);
await selectView(isKnownView(initialView) ? initialView : { kind: "main" }, { replace: true });
window.addEventListener("hashchange", () => void selectUrlView());
if (state.panelOpen) await refreshPanel();
