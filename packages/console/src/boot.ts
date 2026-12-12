import type { Console } from "./lib/console.tsx";
import { firstScreen } from "./state/frame.ts";
import { place } from "./state/overlay-history.ts";
import { formatRoute, hashFollower, parseRoute } from "./state/route.ts";

const HEALTH_EVERY_MS = 30_000;
// The update chip: the page asks once a minute, and the host counts again at most every five, so a poll is one request.
const UPDATE_EVERY_MS = 60_000;

export async function boot({ store, actions }: Console): Promise<void> {
  const { state } = store;
  // First of all: a reload lands on the entry an overlay left behind, and every write after this one belongs on the page's
  // own entry — not on that one, which the next Back would land on to show nothing.
  await place.reloaded();
  // First, before any read that can wait: the bundle this page loaded is what a rebuild is measured against.
  await actions.baselineBuild();
  // A page left open keeps its bundle until it reloads; ask on focus too, since a deploy is most likely to have
  // happened while the person was elsewhere (`build.ts`).
  window.addEventListener("focus", () => {
    void actions.refreshTickets();
    void actions.refreshBuild();
    void actions.refreshUpdate();
  });
  setInterval(() => void actions.refreshHealth(), HEALTH_EVERY_MS);
  setInterval(() => void actions.refreshBuild(), HEALTH_EVERY_MS);
  setInterval(() => void actions.refreshUpdate(), UPDATE_EVERY_MS);

  await actions.refreshTickets();
  // Main's entries are how the page hears that the Tickets changed.
  actions.followTicketChanges();
  void actions.refreshHealth();
  void actions.refreshAccess();
  void actions.refreshUpdate();
  void actions.refreshBuild();

  // The URL names the open view; opening a view writes the URL. Each entry this page pushes carries its place in the
  // page's own run of visits, so the location bar's back and forward know whether there is a visit to go to.
  function writeRoute(push: boolean) {
    const hash = formatRoute(state.view);
    if (location.hash === hash) return;
    if (!push) history.replaceState({ visit: state.visit.at }, "", hash);
    else {
      const at = state.visit.at + 1;
      // A view opened from an overlay takes the overlay's own entry, so Back returns to the view before instead of
      // spending a press on an entry that shows the view just left (overlay-history.ts).
      if (!place.claim(at, hash)) history.pushState({ visit: at }, "", hash);
      actions.setVisit(at, at);
    }
  }

  // The entry's own place, as this page wrote it (history state is the browser's, so it is read as unknown).
  function visitOf(): number | undefined {
    const entry: unknown = history.state;
    return typeof entry === "object" && entry !== null && "visit" in entry && typeof entry.visit === "number" ? entry.visit : undefined;
  }

  // A reload keeps the entry's place; what lay ahead of it is not known, so forward starts off. An entry an overlay
  // pushed does not survive the reload — the reload opens it — so it is stepped out of before the page reads its own
  // address, and the boot's own writes land on the entry the page is on.
  const reloadedAt = visitOf() ?? 0;
  history.replaceState({ visit: reloadedAt }, "");
  actions.setVisit(reloadedAt, reloadedAt);

  // With no route named, Main is the first screen: in its sidebar beside a new tab on the desktop, its drawer's button
  // on the phone.
  const named = parseRoute(location.hash);
  actions.open(firstScreen(named === undefined ? undefined : await actions.resolve(named)));
  writeRoute(false);
  store.on("view", () => writeRoute(true));
  const followHash = hashFollower({
    hash: () => location.hash,
    resolve: actions.resolve,
    shown: () => state.view,
    open: actions.open,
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
