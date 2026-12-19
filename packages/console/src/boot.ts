import type { Console } from "./lib/console.tsx";
import { resumeSnapshot } from "./state/actions/saved.ts";
import { formatRoute, hashFollower, parseRoute } from "./state/route.ts";
import { TAB_LAYOUT_KEY } from "./state/tab-layout.ts";

const HEALTH_EVERY_MS = 30_000;
// The update chip: the page asks once a minute, and the host counts again at most every five, so a poll is one request.
const UPDATE_EVERY_MS = 60_000;

function savePlace(store: Console["store"]): boolean {
  store.emit("snapshot");
  try {
    history.replaceState({ ...history.state, resume: resumeSnapshot(store.state, location.hash) }, "");
    return true;
  } catch {
    // An entry too large for the browser or a throttled write leaves the running page intact.
    return false;
  }
}

/** An automatic replacement needs a successful checkpoint before navigation starts. */
export function reloadConsole(store: Console["store"], version?: string): boolean {
  if (version) {
    try {
      if (sessionStorage.getItem("pivot.failedPage") === version) return false;
      if (!savePlace(store)) return false;
      const previous = new URL(import.meta.url).pathname.split("/")[1];
      const state = { ...history.state, previous, version };
      sessionStorage.setItem("pivot.failedPage", version);
      history.replaceState(state, "", `/${version}/index.html${location.search}${location.hash}`);
    } catch {
      return false;
    }
  } else if (!savePlace(store)) return false;
  location.reload();
  return true;
}

export async function boot({ store, actions }: Console, resume?: ReturnType<typeof resumeSnapshot>): Promise<void> {
  const { state } = store;
  // First, before any read that can wait: the bundle this page loaded is what a rebuild is measured against.
  await actions.baselineBuild();
  // Older hosts may lack the Input panel. Keep the last confirmed mode on a failed refresh.
  const refreshInput = () => void actions.readInputMode().catch(() => undefined);
  refreshInput();
  setInterval(refreshInput, HEALTH_EVERY_MS);
  // A page left open keeps its bundle until it reloads; ask on focus too, since a deploy is most likely to have
  // happened while the person was elsewhere (`build.ts`).
  window.addEventListener("focus", () => {
    refreshInput();
    void actions.refreshTickets();
    void actions.refreshAccess();
    void actions.refreshBuild();
    void actions.refreshUpdate();
  });
  // A quiet read or defer in another browser creates no Main stream entry.
  setInterval(() => {
    if (!document.hidden) void actions.refreshInbox();
  }, HEALTH_EVERY_MS);
  setInterval(() => void actions.refreshHealth(), HEALTH_EVERY_MS);
  setInterval(() => void actions.refreshBuild(), HEALTH_EVERY_MS);
  setInterval(() => void actions.refreshUpdate(), UPDATE_EVERY_MS);

  await actions.refreshTickets();
  // Main's entries are how the page hears that the Tickets changed.
  actions.followTicketChanges(parseRoute(location.hash)?.kind === "report");
  void actions.refreshHealth();
  void actions.refreshAccess();
  void actions.refreshUpdate();
  void actions.refreshBuild();

  // The URL names the open view; opening a view writes the URL. Each entry this page pushes carries its place in the
  // page's own run of visits, so the location bar's back and forward know whether there is a visit to go to.
  function writeRoute(push: boolean) {
    const hash = formatRoute(state.view);
    // A workspace a person emptied on purpose keeps its last URL, marked on the entry: a reload must not reseed a Main
    // nobody opened (state/tab-layout.ts, `emptyWorkspace`).
    const empty = state.layout.areas.center.tabs.length === 0 && state.layout.areas.right.tabs.length === 0;
    const mark = (entry: Record<string, unknown>) => (empty ? { ...entry, emptyWorkspace: true } : entry);
    if (location.hash === hash) {
      if (empty) history.replaceState(mark({ visit: state.visit.at }), "", hash);
      return;
    }
    if (!push) history.replaceState(mark({ visit: state.visit.at }), "", hash);
    else {
      const at = state.visit.at + 1;
      history.pushState(mark({ visit: at }), "", hash);
      actions.setVisit(at, at);
    }
  }

  // A workspace a person emptied stays empty across a reload: closing the last tab does not change the URL, so the
  // entry's mark is written here rather than where a view opens (state/tab-layout.ts reads it back).
  function markEmpty(): void {
    const empty = state.layout.areas.center.tabs.length === 0 && state.layout.areas.right.tabs.length === 0;
    const entry: unknown = history.state;
    const marked = typeof entry === "object" && entry !== null && "emptyWorkspace" in entry && entry.emptyWorkspace === true;
    if (empty === marked) return;
    const visit = typeof entry === "object" && entry !== null && "visit" in entry && typeof entry.visit === "number" ? entry.visit : state.visit.at;
    history.replaceState(empty ? { visit, emptyWorkspace: true } : { visit }, "", location.href);
  }

  // The entry's own place, as this page wrote it (history state is the browser's, so it is read as unknown).
  function visitOf(): number | undefined {
    const entry: unknown = history.state;
    return typeof entry === "object" && entry !== null && "visit" in entry && typeof entry.visit === "number" ? entry.visit : undefined;
  }

  // A reload keeps the entry's place; what lay ahead of it is not known, so forward starts off. The emptied mark is the
  // entry's too, and it is kept: it is what stops this reload from seeding a tab the person closed.
  const emptiedAtLoad = (() => {
    const entry: unknown = history.state;
    return typeof entry === "object" && entry !== null && "emptyWorkspace" in entry && entry.emptyWorkspace === true;
  })();
  const reloadedAt = visitOf() ?? 0;
  history.replaceState(emptiedAtLoad ? { visit: reloadedAt, emptyWorkspace: true } : { visit: reloadedAt }, "");
  actions.setVisit(reloadedAt, reloadedAt);

  // The areas are whatever the saved layout restored — a first visit has Main in the centre — and the URL, when it names
  // a view, opens that one where it lives (a Report already in the right area stays there): nothing is moved to make the
  // URL true, and a URL naming nothing seeds no tab.
  const named = parseRoute(location.hash);
  // A workspace a person emptied keeps its URL and stays empty: the entry says so, and the URL must not seed it back.
  // Any other entry — a reload of a page with tabs, or a link someone followed — opens what it names.
  const nothingOpen = state.layout.areas.center.tabs.length === 0 && state.layout.areas.right.tabs.length === 0;
  if (named !== undefined && !(emptiedAtLoad && nothingOpen)) actions.open(await actions.resolve(named), "center");
  if (resume) {
    state.caret = resume.caret;
    state.scroll = resume.scroll;
    state.targets = resume.targets;
    state.answerTargets = resume.answerTargets;
    state.answerChoices = resume.answerChoices;
    state.updateOpen = resume.updateOpen;
    state.drawer = resume.drawer;
    state.leftView = resume.leftView;
    state.sidebarHidden = resume.sidebarHidden;
  }
  window.addEventListener("compositionstart", () => { state.composing = true; });
  window.addEventListener("compositionend", () => { state.composing = false; });
  // A manual reload normally reads the latest saved layout. A storage event means another tab wrote it,
  // so keep this tab's own place just as an automatic update does.
  let layoutChangedElsewhere = false;
  window.addEventListener("storage", (event) => {
    if (event.key === TAB_LAYOUT_KEY) layoutChangedElsewhere = true;
  });
  window.addEventListener("beforeunload", (event) => {
    if (actions.hasTransientWork()) {
      event.preventDefault();
      event.returnValue = true;
    } else if (layoutChangedElsewhere && !history.state?.resume && location.hash === formatRoute(state.view)) {
      savePlace(store);
    }
  });
  writeRoute(false);
  let followingHash = false;
  store.on("view", () => writeRoute(!followingHash));
  store.on("tabs", markEmpty);
  const followHash = hashFollower({
    hash: () => location.hash,
    resolve: actions.resolve,
    shown: () => state.view,
    open(view) {
      followingHash = true;
      try {
        actions.open(view);
      } finally {
        followingHash = false;
      }
    },
    write: () => writeRoute(false),
  });
  window.addEventListener("hashchange", () => {
    // Back or forward lands on an entry this page wrote; a typed fragment is a new entry, placed after the last one.
    const at = visitOf();
    if (at !== undefined) actions.setVisit(at, Math.max(at, state.visit.last));
    else {
      const next = state.visit.at + 1;
      history.replaceState({ visit: next }, "");
      actions.setVisit(next, next);
    }
    void followHash();
  });
}
