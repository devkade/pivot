// No build step: plain ES module, loaded by index.html. Keeps one `state` object; every render reads it fresh.

const els = {
  nav: document.getElementById("navItems"),
  identity: document.getElementById("identity"),
  instanceLabel: document.getElementById("instanceLabel"),
  health: document.getElementById("healthText"),
  tailnet: document.getElementById("tailnet"),
  transcript: document.getElementById("transcript"),
  loadOlder: document.getElementById("loadOlder"),
  status: document.getElementById("status"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
};

const state = {
  view: { kind: "main" },
  tickets: [],
  // keyed by viewKey(view): { entries: Map<id, entry>, oldest: string|undefined, exhausted: boolean }
  conversations: new Map(),
  sources: [],
};

function viewKey(view) {
  return view.kind === "ticket" ? `ticket:${view.id}` : view.kind;
}

function conversationParam(view) {
  return view.kind === "ticket" ? view.id : "main";
}

async function api(path, init) {
  const url = new URL(path, location.origin);
  const res = await fetch(url, init);
  const body = await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(body?.message ?? `request failed: ${res.status}`);
  return body;
}

function setStatus(text) {
  els.status.textContent = text;
}

function conversationOf(view) {
  let entry = state.conversations.get(viewKey(view));
  if (!entry) {
    entry = { entries: new Map(), oldest: undefined, exhausted: false };
    state.conversations.set(viewKey(view), entry);
  }
  return entry;
}

function addEntries(view, entries, tag) {
  const conv = conversationOf(view);
  for (const entry of entries) conv.entries.set(entry.id, tag ? { ...entry, tag } : entry);
  if (state.view === view || viewKey(state.view) === viewKey(view) || state.view.kind === "all") renderTranscript();
}

function sortedEntries(conv) {
  return [...conv.entries.values()].sort((a, b) => (a.at - b.at) || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

function renderSidebar() {
  els.nav.replaceChildren();
  const items = [{ kind: "main", label: "Main" }, { kind: "all", label: "All" }, ...state.tickets.map((t) => ({ kind: "ticket", id: t.ticketId, label: t.ticketId, status: t.status }))];
  for (const item of items) {
    const div = document.createElement("div");
    div.className = "nav-item" + (viewKey(state.view) === viewKey(item) ? " active" : "");
    const label = document.createElement("span");
    label.textContent = item.label;
    div.appendChild(label);
    if (item.status) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = item.status;
      div.appendChild(badge);
    }
    div.addEventListener("click", () => selectView(item));
    els.nav.appendChild(div);
  }
}

function entryLabel(entry) {
  const parts = [new Date(entry.at || Date.now()).toLocaleTimeString(), entry.kind];
  if (entry.tool) parts.push(entry.tool);
  if (entry.tag) parts.unshift(entry.tag);
  return parts.join(" \u00b7 ");
}

function renderEntry(entry) {
  if (entry.kind === "tool_call" || entry.kind === "tool_result") {
    const details = document.createElement("details");
    details.className = "entry kind-" + entry.kind;
    const summary = document.createElement("summary");
    summary.textContent = entryLabel(entry);
    details.appendChild(summary);
    const pre = document.createElement("pre");
    pre.textContent = entry.args ?? entry.text ?? "";
    details.appendChild(pre);
    return details;
  }
  const div = document.createElement("div");
  div.className = "entry kind-" + entry.kind;
  const head = document.createElement("div");
  head.className = "entry-head";
  head.textContent = entryLabel(entry);
  const body = document.createElement("div");
  body.className = "entry-text";
  body.textContent = entry.text ?? "";
  div.append(head, body);
  return div;
}

function renderTranscript() {
  const box = els.transcript;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const frag = document.createDocumentFragment();
  if (state.view.kind === "all") {
    const main = sortedEntries(conversationOf({ kind: "main" })).map((e) => ({ ...e, tag: "[main]" }));
    const tickets = state.tickets
      .filter((t) => t.status !== "completed" && t.status !== "dropped" && t.status !== "stopped")
      .flatMap((t) => sortedEntries(conversationOf({ kind: "ticket", id: t.ticketId })).map((e) => ({ ...e, tag: `[T-${t.ticketId}]` })));
    const merged = [...main, ...tickets].sort((a, b) => a.at - b.at);
    for (const entry of merged) frag.appendChild(renderEntry(entry));
  } else {
    for (const entry of sortedEntries(conversationOf(state.view))) frag.appendChild(renderEntry(entry));
  }
  els.transcript.replaceChildren(els.loadOlder, frag);
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function loadOlder() {
  if (state.view.kind === "all") return;
  const conv = conversationOf(state.view);
  if (conv.exhausted) return;
  const page = await api(`/api/history?conversation=${encodeURIComponent(conversationParam(state.view))}${conv.oldest ? `&before=${encodeURIComponent(conv.oldest)}` : ""}`);
  if (page.items.length === 0 && page.next === undefined) conv.exhausted = true;
  addEntries(state.view, page.items);
  conv.oldest = page.next;
  if (page.next === undefined) conv.exhausted = true;
}

function closeSources() {
  for (const source of state.sources) source.close();
  state.sources = [];
}

const RETRY_MS = 2000;

// EventSource gives up for good on a non-200 (Pivot down: 503), and a reopened follow may join a shared one that
// skips the gap, so every (re)open first merges the newest history page, then follows after its newest id.
function followConversation(view, tag) {
  const holder = { source: undefined, closed: false, close() { this.closed = true; this.source?.close(); } };
  state.sources.push(holder);
  const open = async () => {
    if (holder.closed) return;
    try {
      const page = await api(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}`);
      addEntries(view, page.items, tag);
      const conv = conversationOf(view);
      if (conv.oldest === undefined && !conv.exhausted) conv.oldest = page.next;
    } catch (error) {
      setStatus(`${error.message ?? error}; retrying`);
      setTimeout(() => void open(), RETRY_MS);
      return;
    }
    if (holder.closed) return;
    const newest = sortedEntries(conversationOf(view)).at(-1)?.id;
    const source = new EventSource(`/api/follow?conversation=${encodeURIComponent(conversationParam(view))}${newest ? `&after=${encodeURIComponent(newest)}` : ""}`);
    holder.source = source;
    source.onopen = () => setStatus("");
    source.onmessage = (event) => {
      const payload = JSON.parse(event.data);
      if (payload.type === "entries") {
        addEntries(view, payload.entries, tag);
        if (view.kind === "main" && payload.entries.length > 0) void refreshTickets();
      }
    };
    source.onerror = () => {
      source.close();
      setStatus("follow connection lost; retrying");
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
    setStatus(String(error.message ?? error));
  }
}

async function refreshHealth() {
  try {
    const { entries } = await api("/api/health");
    els.health.textContent = entries.map((e) => `${e.key}: ${e.status}${e.detail ? ` (${e.detail})` : ""}`).join("  \u2022  ") || "no health entries";
  } catch {
    els.health.textContent = "health unavailable";
  }
}

// Shows which Pivot this console is attached to, so a dev page is never mistaken for prod: the instance name in the
// header and sidebar, the document title, and (for any PIVOT_HOME other than the default) an amber accent class.
function renderIdentity(identity) {
  if (!identity) return;
  document.title = `Pivot \u00b7 ${identity.instance}`;
  els.instanceLabel.textContent = identity.instance;
  els.identity.textContent = identity.instance;
  const home = document.createElement("span");
  home.className = "home";
  home.textContent = identity.home;
  els.identity.appendChild(home);
  document.body.classList.toggle("non-default-home", !identity.defaultHome);
}

async function refreshTailnet() {
  let access;
  try {
    access = await api("/api/access");
  } catch {
    return;
  }
  renderIdentity(access.identity);
  els.tailnet.replaceChildren();
  if (access.state !== "ready" || !access.url) return;
  const link = document.createElement("span");
  link.textContent = access.url;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "copy";
  copy.addEventListener("click", () => void navigator.clipboard?.writeText(`${access.url}/`));
  els.tailnet.append(link, copy);
}

async function selectView(view) {
  state.view = view;
  closeSources();
  renderSidebar();
  renderTranscript();
  setStatus("loading\u2026");
  try {
    if (view.kind === "all") {
      for (const v of [{ kind: "main" }, ...state.tickets.filter((t) => t.status !== "completed" && t.status !== "dropped" && t.status !== "stopped").map((t) => ({ kind: "ticket", id: t.ticketId }))]) {
        followConversation(v, v.kind === "main" ? "[main]" : `[T-${v.id}]`);
      }
    } else {
      followConversation(view);
    }
    setStatus("");
  } catch (error) {
    setStatus(String(error.message ?? error));
  }
  renderTranscript();
}

els.loadOlder.addEventListener("click", () => void loadOlder());

els.composer.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = els.input.value.trim();
  if (!text) return;
  els.send.disabled = true;
  try {
    const body = { text, clientMessageId: crypto.randomUUID() };
    if (state.view.kind === "ticket") body.ticketId = state.view.id;
    await api("/api/say", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    els.input.value = "";
  } catch (error) {
    setStatus(String(error.message ?? error));
  } finally {
    els.send.disabled = false;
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
await refreshTailnet();
setInterval(() => void refreshHealth(), 30_000);
await selectView({ kind: "main" });
