// What a person can do, for both shells: open a view, send, load older entries, change the model, stop Main or a
// Ticket, fold a row. Each action writes the store and emits the topic that changed; none touches the DOM, so the same
// answer given in either shell lands in the one state both read. `client` is the only way out to the server
// (`client.js`).

import { destination } from "./destination.js";
import { collectPages, defaultLevel, joinReads, nextLevel, SECTION_STATUSES, thinkingLabel, toggleFold } from "./model.js";
import { formatRoute, parseRoute } from "./route.js";
import { conversationParam, MAIN, openTickets, sameView, viewKey, viewOfKey } from "./store.js";
import { closeTab, withTab } from "./tabs.js";
import { answerWords, connectionWords } from "./status.js";
import { stateLabel } from "./tools.js";

// At most this many manual expansions are remembered; the oldest go first, so a long session cannot grow without end.
const OVERRIDE_MAX = 200;
// A follow that failed (Pivot down: 503) is opened again after this long.
const RETRY_MS = 2000;
// The list reads: the in-flight section whole, in pages of the most the host allows; the finished one a page at a time.
const IN_FLIGHT_PAGE = 25;
const FINISHED_PAGE = 20;
const PANEL_OPEN_KEY = "pivot.panel.open";
const PANEL_TAB_KEY = "pivot.panel.tab";
const FINISHED_OPEN_KEY = "pivot.sidebar.finishedOpen";
const TABS_KEY = "pivot.tabs";
const MAIN_HIDDEN_KEY = "pivot.main.hidden";
const SIDEBAR_HIDDEN_KEY = "pivot.sidebar.hidden";
const SIDEBAR_SIDE_KEY = "pivot.sidebar.side";
const draftKey = (view) => `pivot.draft.${viewKey(view)}`;

// The tabs as the routes that name them; anything stored that names no view is dropped.
function readTabs(raw) {
  try {
    const routes = JSON.parse(raw ?? "[]");
    // Each saved route stands alone: one that is not a string or not a route is dropped, not the whole list.
    const views = Array.isArray(routes) ? routes.filter((route) => typeof route === "string").map(parseRoute) : [];
    return views.filter((view) => view !== undefined).reduce(withTab, []);
  } catch {
    return [];
  }
}

/** What an earlier visit chose, read from `storage` (a `localStorage`), for `initialState`. */
export function savedChoices(storage) {
  return {
    panelOpen: storage.getItem(PANEL_OPEN_KEY) === "1",
    panelTab: storage.getItem(PANEL_TAB_KEY) ?? undefined,
    finishedOpen: storage.getItem(FINISHED_OPEN_KEY) === "1",
    tabs: readTabs(storage.getItem(TABS_KEY)),
    mainHidden: storage.getItem(MAIN_HIDDEN_KEY) === "1",
    sidebarHidden: storage.getItem(SIDEBAR_HIDDEN_KEY) === "1",
    sidebarSide: storage.getItem(SIDEBAR_SIDE_KEY) ?? undefined,
  };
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

/**
 * The entries a view shows, oldest first. All mixes every open Ticket's conversation, each entry tagged with its Ticket;
 * it leaves Main's out, because Main's conversation has one place and All is not it.
 */
export function entriesOfView(state, view) {
  if (view.kind !== "all") return sortedEntries(conversationIn(state, view));
  return openTickets(state.tickets)
    .flatMap((ticket) => sortedEntries(conversationIn(state, { kind: "ticket", id: ticket.ticketId })).map((entry) => ({ ...entry, tag: `T-${ticket.ticketId}`, role: "executor" })))
    .sort((a, b) => a.at - b.at);
}

/** The views whose conversations a view reads: All reads the open Tickets, any other view its own. */
export const conversationsOf = (state, view) => (view.kind === "all" ? openTickets(state.tickets).map((ticket) => ({ kind: "ticket", id: ticket.ticketId })) : [view]);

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

/** The person's pick in the composer of a view: a Ticket view defaults to its own Executor, everything else to Main. */
export const targetOf = (state, view) => (view.kind === "ticket" ? (state.targets.get(viewKey(view)) ?? "ticket") : "main");

/**
 * The Ticket a view names, as the list holds it, or else as it was read on its own (`loadTicket`): the list's page
 * holds only the newest Tickets, and an older one opened by a link or a kept tab is still that Ticket. `undefined` for
 * a view that is not a Ticket, one not read yet, or one whose read failed.
 */
export function ticketOf(state, view) {
  if (view.kind !== "ticket") return undefined;
  const listed = state.tickets.find((ticket) => ticket.ticketId === view.id);
  if (listed !== undefined) return listed;
  const read = state.ticketViews.get(view.id);
  return read?.error === undefined ? read : undefined;
}

/** Where the composer of a view sends and the words for it: the pick, unless the Ticket's status rules it out. */
export const destinationOf = (state, view) => destination(view, ticketOf(state, view)?.status, targetOf(state, view));

/** The catalogue entry of the model a conversation runs now, or `undefined`. */
export function currentCatalogueModel(agent) {
  const { settings, catalogue } = agent ?? {};
  return catalogue?.items.find((item) => item.provider === settings?.model?.provider && item.model === settings?.model?.model);
}

const message = (error) => error?.message ?? String(error);

/**
 * The actions over `store`. `client` reaches the server, `storage` keeps drafts and choices between visits,
 * `setTimeout` schedules a follow's retry, `randomId` names a sent message and `now` stamps when Pivot was last heard
 * from and when a list was read.
 */
export function createActions({ store, client, storage, setTimeout, randomId, now = () => Date.now() }) {
  const { state } = store;
  // keyed by viewKey: { count, holder } for each conversation followed now.
  const follows = new Map();

  const connectionNow = () => connectionWords({ connected: state.connected, failures: state.connFailures, lastEventAt: state.lastEventAt, detail: state.connDetail }, now());

  // A follow opened, or an attempt to open one failed: the failures count up until one opens again. A change of state
  // (live, reconnecting, cannot reach) is said once on the status line, the page's one live region (#160); another
  // failed attempt in the same state is not.
  function setConnected(connected, detail) {
    const before = connectionNow().state;
    state.connected = connected;
    state.connFailures = connected ? 0 : state.connFailures + 1;
    state.connDetail = connected ? undefined : (detail ?? state.connDetail);
    if (connected) state.lastEventAt = now();
    store.emit("connection");
    const after = connectionNow();
    if (after.state !== before) announce(after.label);
  }

  function setTabs(tabs, emit = true) {
    if (tabs === state.tabs) return;
    state.tabs = tabs;
    storage.setItem(TABS_KEY, JSON.stringify(tabs.map(formatRoute)));
    if (emit) store.emit("tabs");
  }

  // One of the desktop frame's on/off choices, kept for the next visit.
  function setFrame(field, key, on) {
    if (state[field] === on) return;
    state[field] = on;
    storage.setItem(key, on ? "1" : "0");
    store.emit("frame");
  }

  // A frame field not kept between visits (Main enlarged, the phone's list): a fresh open starts without it, and only
  // `firstScreen` enlarges Main.
  function setUnsaved(field, on) {
    if (state[field] === on) return;
    state[field] = on;
    store.emit("frame");
  }
  const setMainWide = (wide) => setUnsaved("mainWide", wide);

  // The panel (Jobs, Models, Extensions) sits in the body on the desktop, under an enlarged Main: the two exclude each
  // other, so a panel that says it is open is one that can be seen and used.
  function setPanelOpen(open) {
    if (open) setMainWide(false);
    if (state.panelOpen === open) return;
    state.panelOpen = open;
    storage.setItem(PANEL_OPEN_KEY, open ? "1" : "0");
    store.emit("panel");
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
        // Where the paging stands is set before the entries are told, so a part that reads both sees them together.
        const conversation = conversationIn(state, view);
        if (conversation.oldest === undefined && !conversation.exhausted) conversation.oldest = page.next;
        if (page.next === undefined) conversation.exhausted = true;
        addEntries(view, page.items);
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
          state.lastEventAt = now();
          addEntries(view, entries);
          // The finished answers are said once, as the stream brings them, in one line for the batch (a later one would
          // overwrite an earlier); a history page read on (re)open is never said.
          const said = answerWords(view.kind === "main" ? "Main" : ticketOf(state, view)?.title || view.id, entries.filter((entry) => entry.kind === "assistant").map((entry) => entry.text ?? ""));
          if (said !== undefined) announce(said);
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

  // Each read of the list starts over; only the newest one started is applied, so an older answer arriving late (or a
  // "더 보기" racing a refresh) never puts back a shorter list.
  let listReads = 0;
  const ticketPage = (statuses, limit) => (cursor) => {
    const query = new URLSearchParams(statuses.map((status) => ["status", status]));
    query.set("limit", String(limit));
    if (cursor !== undefined) query.set("cursor", cursor);
    return client.request(`/api/tickets?${query}`);
  };

  /**
   * Reads the list: every in-flight Ticket, following the cursor to its end (a quiet one never drops off), and the
   * finished ones up to the pages the person asked for, with how many there are in all (#149). A failed read keeps the
   * list it had and marks it stale; it says nothing about the follows' connection.
   */
  async function refreshTickets() {
    const read = ++listReads;
    const wanted = state.finishedPages * FINISHED_PAGE;
    try {
      const [open, done] = await Promise.all([
        collectPages(ticketPage(SECTION_STATUSES.inFlight, IN_FLIGHT_PAGE)),
        collectPages(ticketPage(SECTION_STATUSES.finished, FINISHED_PAGE), (items) => items.length < wanted),
      ]);
      if (read !== listReads) return;
      state.tickets = joinReads(open.items, done.items);
      state.finished = { total: SECTION_STATUSES.finished.reduce((sum, status) => sum + (done.counts?.[status] ?? 0), 0), more: done.next !== undefined };
      state.ticketsRead = { failed: false, readAt: now() };
    } catch {
      if (read !== listReads || state.ticketsRead.failed) return;
      state.ticketsRead = { ...state.ticketsRead, failed: true };
    }
    store.emit("tickets");
  }

  /** "더 보기" under the finished section: one more page of it, read with the rest of the list. */
  function showMoreFinished() {
    state.finishedPages += 1;
    return refreshTickets();
  }

  // A failed read keeps the entries of the last read that worked, and says so.
  async function refreshHealth() {
    try {
      state.health = { entries: (await client.request("/api/health")).entries, failed: false, readAt: now() };
    } catch {
      state.health = { ...state.health, failed: true };
    }
    store.emit("health");
  }

  /** Retry now: every follow reopens at once instead of after its delay, and the list and the Health board are read. */
  function reconnect() {
    for (const [key, entry] of follows) {
      entry.holder.close();
      entry.holder = openFollow(viewOfKey(key));
    }
    void refreshTickets();
    void refreshHealth();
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
        // The host takes a role's model with every write, so a level-only change names the model the settings file holds
        // now: the one this page read earlier may have been replaced since, from the Models view or another page.
        const model = change.model ?? (await client.request("/api/models")).roles.find((row) => row.role === "main")?.model;
        if (!model) throw new Error("이 대화에는 변경할 모델이 없습니다");
        await client.post("/api/models", { role: "main", model, ...(change.thinkingLevel === undefined ? {} : { thinkingLevel: change.thinkingLevel }) });
      } else {
        const settings = await client.post("/api/agent", { conversation: conversationParam(view), ...change });
        state.agents.set(key, { ...agent, settings });
      }
      // A model is `{ provider, model }`, as the picker passes it and the host takes it; it reads as "provider/model".
      announce(change.model === undefined ? `사고 수준을 ${thinkingLabel(change.thinkingLevel)}(으)로 바꿨습니다` : `모델을 ${change.model.provider}/${change.model.model}(으)로 바꿨습니다`);
    } catch (error) {
      setError(view, message(error));
    }
    setPicker(view, undefined);
    if (view.kind === "main") await loadAgent(view);
    else store.emit("agent", key);
    // The Models view names the same choice; a change made from the toolbar is not left looking absent there.
    store.emit("panel");
  }

  // The Models view wrote a role's model to the settings file. Main's composer shows Main's settings and offers that
  // model's levels, so it reads them again; the Executor's choice reaches only Tickets that start after it.
  async function modelSaved(role) {
    if (role === "main") await loadAgent(MAIN);
  }

  /**
   * Says on the page's one status line (#160) what an action just did, or what came on its own: a finished answer, a
   * change of the connection's state. Focus stays where it is.
   */
  function announce(text) {
    state.status = text;
    store.emit("status");
  }

  return {
    /** The client's own request, for a part that lists what a host route returns (the panel's Jobs, Models, Extensions). */
    request: client.request,
    setConnected,
    reconnect,
    announce,
    watch,
    /**
     * Follows Main until the returned release is called, whatever is open. Main's new entries are the page's signal that
     * the Tickets changed (one started, one finished): All and a Ticket view do not show Main, yet still need it.
     */
    followTicketChanges: () => followOne(MAIN),
    refreshTickets,
    showMoreFinished,
    refreshHealth,
    refreshAccess,
    loadAgent,
    applyAgentChange,
    modelSaved,
    setPicker,

    /**
     * Opens `view`: the one thing both shells show as open, and what the URL names. A Ticket or All also opens as a body
     * tab (or focuses the tab it has); Main opens in its own sidebar, which opening it shows.
     */
    open(view) {
      if (view.kind === "main") setFrame("mainHidden", MAIN_HIDDEN_KEY, false);
      // A tab opened from an enlarged Main (a Ticket link, say) has to show: Main goes back to its sidebar.
      else setMainWide(false);
      // Opening anything on the phone closes the list over it, so what was opened is what shows.
      setUnsaved("phoneList", false);
      if (sameView(view, state.view)) return;
      state.view = view;
      setTabs(withTab(state.tabs, view));
      // A view opens as it did the first time: its composer sends to its default, with no error left from before.
      state.targets.delete(viewKey(view));
      state.errors.delete(viewKey(view));
      const picker = state.openPicker !== undefined;
      state.openPicker = undefined;
      store.emit("view");
      if (picker) store.emit("picker");
      // The status line never speaks of a view that is no longer in front.
      if (state.status !== "") announce("");
    },

    /** Closes `view`'s body tab; closing the open one opens its neighbour, or Main when it was the last. */
    closeTab(view) {
      const next = closeTab(state.tabs, state.view.kind === "main" ? undefined : state.view, view);
      if (next.tabs === state.tabs) return;
      // The shown view moves first, so nothing is ever drawn showing a tab that is already gone.
      setTabs(next.tabs, false);
      if (!sameView(next.active ?? MAIN, state.view)) this.open(next.active ?? MAIN);
      store.emit("tabs");
    },

    /** Hides or shows Main's sidebar (the title bar's toggle, Alt+M). Its draft and reading position stay as they were. */
    setMainHidden(hidden) {
      if (hidden) setMainWide(false);
      setFrame("mainHidden", MAIN_HIDDEN_KEY, hidden);
    },
    /**
     * Enlarges Main over the body, or shrinks it back to its sidebar. The body's tabs, the open tab and every draft and
     * reading position stay as they were underneath; the panel, which would lie under Main, closes. Only a person does
     * this: nothing that arrives enlarges Main.
     */
    setMainWide(wide) {
      if (wide) {
        setFrame("mainHidden", MAIN_HIDDEN_KEY, false);
        setPanelOpen(false);
      }
      setMainWide(wide);
    },
    /** The phone: lays the list of conversations over the open one, or takes it away (the top bar's list button). */
    setPhoneList: (open) => setUnsaved("phoneList", open),
    setSidebarHidden: (hidden) => setFrame("sidebarHidden", SIDEBAR_HIDDEN_KEY, hidden),
    /** Puts the primary sidebar on `side` ("left" or "right"); Main moves to the other side. */
    setSidebarSide(side) {
      if (state.sidebarSide === side) return;
      state.sidebarSide = side;
      storage.setItem(SIDEBAR_SIDE_KEY, side);
      store.emit("frame");
    },
    setQuery(query) {
      if (state.query === query) return;
      state.query = query;
      store.emit("query");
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
      if (!destinationOf(state, view).switchable) return;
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
      // Where it goes is read once, when it is sent: the chip may be flipped while the request is out.
      const toExecutor = destinationOf(state, view).to === "ticket";
      try {
        let resumed = false;
        if (toExecutor) {
          const delivered = await client.post("/api/deliver", { ticketId: view.id, text: body, clientMessageId: randomId() });
          // The core reopened an ended Ticket (GLOSSARY: Resume): say so, and read the list so its status follows.
          resumed = delivered?.delivery === "resumed";
        } else {
          await client.post("/api/say", { text: body, clientMessageId: randomId(), ...(view.kind === "ticket" ? { ticketId: view.id } : {}) });
        }
        if (storage.getItem(draftKey(view)) === text) storage.removeItem(draftKey(view));
        // The conversation that was written to shows its newest entry, where the answer will land.
        store.emit("sent", key);
        announce(resumed ? "보냈고, 이 Ticket이 다시 열렸습니다" : toExecutor ? "이 Ticket의 Executor에게 보냈습니다" : "Main에게 보냈습니다");
        if (resumed) void refreshTickets();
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

    /** Stops Main's own run; Main answers its waiting messages next. */
    async stopMain() {
      try {
        await client.post("/api/abort", { target: "main" });
        announce("Main의 실행을 멈췄습니다");
      } catch (error) {
        setError(MAIN, message(error));
      }
    },

    /**
     * Stops a Ticket for good (#152): the core's `stop`, as Main's stop_ticket calls it. The status line says what the
     * core answered, and the list is read again, so the view and the sidebar show the Ticket as it now is.
     */
    async stopTicket(view) {
      try {
        const result = await client.post(`/api/tickets/${encodeURIComponent(view.id)}/stop`, {});
        if (result.result === "stopped") announce("Ticket을 중지했습니다");
        else if (result.result === "already_stopped") announce("이미 중지된 Ticket입니다");
        else announce(`이미 끝난 Ticket이라 중지하지 않았습니다: ${stateLabel(result.status)}`);
      } catch (error) {
        setError(view, message(error));
      }
      await refreshTickets();
    },

    /**
     * Reads one Ticket's view (`/api/tickets/<id>`: its status, outcome, times and Assignments) into `ticketViews`, for
     * a Ticket the list's page does not hold and for an ended Ticket's summary. A failed read is kept as `{ error }`.
     */
    async loadTicket(view) {
      try {
        state.ticketViews.set(view.id, await client.request(`/api/tickets/${encodeURIComponent(view.id)}`));
      } catch (error) {
        state.ticketViews.set(view.id, { error: message(error) });
      }
      store.emit("ticket", view.id);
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

    setPanelOpen,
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
