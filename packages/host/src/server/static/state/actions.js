// What a person can do, for both shells: open a view, send, load older entries, change the model, stop Main, fold a
// row. Each action writes the store and emits the topic that changed; none touches the DOM, so the same answer given in
// either shell lands in the one state both read. `client` is the only way out to the server (`client.js`).

import { defaultLevel, nextLevel, toggleFold } from "./model.js";
import { conversationParam, MAIN, openTickets, sameView, viewKey } from "./store.js";

// At most this many manual expansions are remembered; the oldest go first, so a long session cannot grow without end.
const OVERRIDE_MAX = 200;
// A follow that failed (Pivot down: 503) is opened again after this long.
const RETRY_MS = 2000;
const PANEL_OPEN_KEY = "pivot.panel.open";
const PANEL_TAB_KEY = "pivot.panel.tab";
const FINISHED_OPEN_KEY = "pivot.sidebar.finishedOpen";
const draftKey = (view) => `pivot.draft.${viewKey(view)}`;

/** What an earlier visit chose, read from `storage` (a `localStorage`), for `initialState`. */
export function savedChoices(storage) {
  return { panelOpen: storage.getItem(PANEL_OPEN_KEY) === "1", panelTab: storage.getItem(PANEL_TAB_KEY) ?? undefined, finishedOpen: storage.getItem(FINISHED_OPEN_KEY) === "1" };
}

const roleOfView = (view) => (view.kind === "main" ? "main" : "executor");

export function sortedEntries(conversation) {
  return [...conversation.entries.values()].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

function conversationIn(state, view) {
  const key = viewKey(view);
  let conversation = state.conversations.get(key);
  if (!conversation) {
    conversation = { entries: new Map(), oldest: undefined, exhausted: false, loaded: false, error: undefined };
    state.conversations.set(key, conversation);
  }
  return conversation;
}

/** The entries a view shows, oldest first. All mixes Main and every open Ticket, each entry tagged with where it came from. */
export function entriesOfView(state, view) {
  if (view.kind !== "all") return sortedEntries(conversationIn(state, view));
  const main = sortedEntries(conversationIn(state, MAIN)).map((entry) => ({ ...entry, tag: "main", role: "main" }));
  const tickets = openTickets(state.tickets).flatMap((ticket) =>
    sortedEntries(conversationIn(state, { kind: "ticket", id: ticket.ticketId })).map((entry) => ({ ...entry, tag: `T-${ticket.ticketId}`, role: "executor" })),
  );
  return [...main, ...tickets].sort((a, b) => a.at - b.at);
}

/** The views whose conversations a view reads: All reads Main and the open Tickets, any other view its own. */
export const conversationsOf = (state, view) => (view.kind === "all" ? [MAIN, ...openTickets(state.tickets).map((ticket) => ({ kind: "ticket", id: ticket.ticketId }))] : [view]);

function prefixed(map, view) {
  const prefix = `${viewKey(view)}:`;
  const out = new Map();
  for (const [key, value] of map) if (key.startsWith(prefix)) out.set(key.slice(prefix.length), value);
  return out;
}
/** A view's row overrides and opened cards, as the plain `Map<rowId, …>` the renderer reads. */
export const overridesFor = (state, view) => prefixed(state.rowOverrides, view);
export const cardsFor = (state, view) => prefixed(state.cardOpen, view);

function remember(map, key, value) {
  map.delete(key);
  if (value !== undefined) map.set(key, value);
  while (map.size > OVERRIDE_MAX) map.delete(map.keys().next().value);
}

/** Where the composer of a view sends: a Ticket view defaults to its own Executor, everything else to Main. */
export const targetOf = (state, view) => (view.kind === "ticket" ? (state.targets.get(viewKey(view)) ?? "ticket") : "main");

/** The catalogue entry of the model a conversation runs now, or `undefined`. */
export function currentCatalogueModel(agent) {
  const { settings, catalogue } = agent ?? {};
  return catalogue?.items.find((item) => item.provider === settings?.model?.provider && item.model === settings?.model?.model);
}

const message = (error) => error?.message ?? String(error);

/**
 * The actions over `store`. `client` reaches the server, `storage` keeps drafts and choices between visits,
 * `setTimeout` schedules a follow's retry and `randomId` names a sent message.
 */
export function createActions({ store, client, storage, setTimeout, randomId }) {
  const { state } = store;
  // keyed by viewKey: { count, holder } for each conversation followed now.
  const follows = new Map();

  function setConnected(connected, detail) {
    state.connected = connected;
    state.connDetail = connected ? undefined : detail;
    store.emit("connection");
  }

  function addEntries(view, entries) {
    const conversation = conversationIn(state, view);
    conversation.loaded = true;
    conversation.error = undefined;
    for (const entry of entries) conversation.entries.set(entry.id, { ...entry, role: roleOfView(view) });
    store.emit("conversation", viewKey(view));
  }

  // EventSource gives up for good on a non-200 (Pivot down: 503), and a reopened follow may join a shared one that
  // skips the gap, so every (re)open first merges the newest history page, then follows after its newest id.
  function openFollow(view) {
    const holder = {
      stream: undefined,
      closed: false,
      close() {
        this.closed = true;
        this.stream?.close();
      },
    };
    const retry = () => setTimeout(() => void open(), RETRY_MS);
    const open = async () => {
      if (holder.closed) return;
      try {
        const page = await client.request(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}`);
        if (holder.closed) return;
        addEntries(view, page.items);
        const conversation = conversationIn(state, view);
        if (conversation.oldest === undefined && !conversation.exhausted) conversation.oldest = page.next;
        if (page.next === undefined) conversation.exhausted = true;
      } catch (error) {
        if (holder.closed) return;
        conversationIn(state, view).error = message(error);
        setConnected(false, message(error));
        store.emit("conversation", viewKey(view));
        retry();
        return;
      }
      const newest = sortedEntries(conversationIn(state, view)).at(-1)?.id;
      holder.stream = client.follow(conversationParam(view), newest, {
        onOpen: () => setConnected(true),
        onEntries: (entries) => {
          addEntries(view, entries);
          if (view.kind === "main" && entries.length > 0) void refreshTickets();
        },
        // Leaving a view closes its follow, and the browser reports that as an error: it is not a lost connection.
        onError: () => {
          if (holder.closed) return;
          setConnected(false);
          retry();
        },
      });
    };
    void open();
    return holder;
  }

  function followOne(view) {
    const key = viewKey(view);
    const current = follows.get(key);
    if (current) current.count += 1;
    else follows.set(key, { count: 1, holder: openFollow(view) });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const entry = follows.get(key);
      if (!entry) return;
      entry.count -= 1;
      // A shell swap releases and takes the same conversation in one turn: closing waits for the turn to end, so the
      // swap keeps the open stream instead of reopening it.
      queueMicrotask(() => {
        if (entry.count > 0 || follows.get(key) !== entry) return;
        follows.delete(key);
        entry.holder.close();
      });
    };
  }

  /** Follows the conversations `view` shows until the returned release is called. */
  function watch(view) {
    const releases = conversationsOf(state, view).map(followOne);
    return () => {
      for (const release of releases) release();
    };
  }

  async function refreshTickets() {
    try {
      const page = await client.request("/api/tickets");
      state.tickets = page.items;
      store.emit("tickets");
    } catch (error) {
      setConnected(false, message(error));
    }
  }

  async function refreshHealth() {
    try {
      state.health = (await client.request("/api/health")).entries;
    } catch {
      state.health = null;
    }
    store.emit("health");
  }

  async function refreshAccess() {
    try {
      state.access = await client.request("/api/access");
    } catch {
      return;
    }
    store.emit("access");
  }

  function setError(view, text) {
    if (text === undefined) state.errors.delete(viewKey(view));
    else state.errors.set(viewKey(view), text);
    store.emit("composer", viewKey(view));
  }

  function setPicker(view, which) {
    state.openPicker = which === undefined ? undefined : { key: viewKey(view), which };
    store.emit("picker");
  }

  async function loadAgent(view) {
    const key = viewKey(view);
    if (view.kind === "all") state.agents.delete(key);
    else {
      try {
        state.agents.set(key, await client.request(`/api/agents?conversation=${encodeURIComponent(conversationParam(view))}`));
      } catch (error) {
        state.agents.delete(key);
        setConnected(false, message(error));
      }
    }
    store.emit("agent", key);
  }

  // Main's model and thinking level are the host's settings, not one conversation's: they go through /api/models into
  // the settings file, so a restart keeps the choice. A Ticket's pick stays its own period's. Refreshed from the host's
  // answer, never assumed: a level the model does not support comes back clamped.
  async function applyAgentChange(view, change) {
    const key = viewKey(view);
    const agent = state.agents.get(key);
    try {
      if (view.kind === "main") {
        const model = change.model ?? agent?.settings?.model;
        if (!model) throw new Error("this conversation has no model to change");
        await client.post("/api/models", { role: "main", model, ...(change.thinkingLevel === undefined ? {} : { thinkingLevel: change.thinkingLevel }) });
      } else {
        const settings = await client.post("/api/agent", { conversation: conversationParam(view), ...change });
        state.agents.set(key, { ...agent, settings });
      }
    } catch (error) {
      setError(view, message(error));
    }
    setPicker(view, undefined);
    if (view.kind === "main") await loadAgent(view);
    else store.emit("agent", key);
    // The Models view names the same choice; a change made from the toolbar is not left looking absent there.
    store.emit("panel");
  }

  return {
    /** The client's own request, for a part that lists what a host route returns (the panel's Jobs, Models, Extensions). */
    request: client.request,
    setConnected,
    watch,
    refreshTickets,
    refreshHealth,
    refreshAccess,
    loadAgent,
    applyAgentChange,
    setPicker,

    /** Opens `view`: the one thing both shells show as open, and what the URL names. */
    open(view) {
      if (sameView(view, state.view)) return;
      state.view = view;
      // A view opens as it did the first time: its composer sends to its default, with no error left from before.
      state.targets.clear();
      state.errors.clear();
      const picker = state.openPicker !== undefined;
      state.openPicker = undefined;
      store.emit("view");
      if (picker) store.emit("picker");
    },

    /** `view`, or Main when it names a Ticket the host does not know: a link to a deleted or mistyped Ticket opens Main. */
    async resolve(view) {
      if (view.kind !== "ticket" || state.tickets.some((ticket) => ticket.ticketId === view.id)) return view;
      try {
        await client.request(`/api/tickets/${encodeURIComponent(view.id)}`);
        return view;
      } catch (error) {
        // Only the host's answer about the id (no such Ticket, or not an id at all) sends the link to Main; a host that
        // is down leaves the link's view open, and its conversation says why it is empty.
        return error.status === 404 || error.status === 400 ? MAIN : view;
      }
    },

    /** Shift+Tab's cycle through the current model's levels; false when there is no level to move to. */
    cycleThinking(view) {
      const agent = state.agents.get(viewKey(view));
      if (view.kind === "all" || !agent) return false;
      const next = nextLevel(currentCatalogueModel(agent)?.thinkingLevels, agent.settings?.thinkingLevel ?? "off");
      if (next === undefined) return false;
      void applyAgentChange(view, { thinkingLevel: next });
      return true;
    },

    toggleTarget(view) {
      if (view.kind !== "ticket") return;
      state.targets.set(viewKey(view), targetOf(state, view) === "ticket" ? "main" : "ticket");
      store.emit("composer", viewKey(view));
    },

    draftOf: (view) => storage.getItem(draftKey(view)) ?? "",
    setDraft(view, text) {
      if (text === "") storage.removeItem(draftKey(view));
      else storage.setItem(draftKey(view), text);
    },

    /**
     * Sends `text` from the composer of `view`: to the Ticket's Executor or to Main, as `targetOf` says. Once sent, the
     * stored draft is the one source every mounted composer reloads on `sent` (a shell swap may have replaced the one
     * that sent it), so the sent text leaves it, and only if nothing was typed since.
     */
    async send(view, text) {
      const key = viewKey(view);
      const body = text.trim();
      if (body === "" || state.sending.has(key)) return false;
      state.sending.add(key);
      state.errors.delete(key);
      store.emit("composer", key);
      try {
        if (view.kind === "ticket" && targetOf(state, view) === "ticket") {
          await client.post("/api/deliver", { ticketId: view.id, text: body, clientMessageId: randomId() });
        } else {
          await client.post("/api/say", { text: body, clientMessageId: randomId(), ...(view.kind === "ticket" ? { ticketId: view.id } : {}) });
        }
        if (storage.getItem(draftKey(view)) === text) storage.removeItem(draftKey(view));
        // The conversation that was written to shows its newest entry, where the answer will land.
        store.emit("sent", key);
        return true;
      } catch (error) {
        state.errors.set(key, message(error));
        return false;
      } finally {
        state.sending.delete(key);
        store.emit("composer", key);
      }
    },

    async loadOlder(view) {
      if (view.kind === "all") return;
      const conversation = conversationIn(state, view);
      if (conversation.exhausted) return;
      const page = await client.request(`/api/history?conversation=${encodeURIComponent(conversationParam(view))}${conversation.oldest ? `&before=${encodeURIComponent(conversation.oldest)}` : ""}`);
      conversation.oldest = page.next;
      if (page.next === undefined) conversation.exhausted = true;
      addEntries(view, page.items);
    },

    /** Only Main's own run can be stopped from the page; a Ticket is stopped with stop_ticket. */
    async stopMain() {
      try {
        await client.post("/api/abort", { target: "main" });
      } catch (error) {
        setError(MAIN, message(error));
      }
    },

    /** One row's own line opens it or shuts it. Landing on the default drops the override, so the policy governs it again. */
    toggleRow(view, rowKey, role, kind) {
      const key = `${viewKey(view)}:${rowKey}`;
      const base = defaultLevel(kind === "thought" ? "thought" : "steps", role);
      const next = toggleFold(state.rowOverrides.get(key) ?? base);
      remember(state.rowOverrides, key, next === base ? undefined : next);
    },

    rememberCard(view, itemId, open) {
      remember(state.cardOpen, `${viewKey(view)}:${itemId}`, open);
    },

    rememberScroll(view, position) {
      state.scroll.set(viewKey(view), position);
    },
    rememberCaret(view, caret) {
      state.caret.set(viewKey(view), caret);
    },

    setPanelOpen(open) {
      state.panelOpen = open;
      storage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
      store.emit("panel");
    },
    selectPanelTab(id) {
      if (state.panelTab === id) return;
      state.panelTab = id;
      storage.setItem(PANEL_TAB_KEY, id);
      store.emit("panel");
    },
    setFinishedOpen(open) {
      state.finishedOpen = open;
      storage.setItem(FINISHED_OPEN_KEY, open ? "1" : "0");
      store.emit("sidebar");
    },
    setSheetOpen(open) {
      if (state.sheetOpen === open) return;
      state.sheetOpen = open;
      store.emit("sheet");
    },
  };
}
