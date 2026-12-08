import type { Console } from "./lib/console.tsx";
import { firstScreen } from "./state/frame.ts";
import { formatRoute, hashFollower, parseRoute } from "./state/route.ts";

const HEALTH_EVERY_MS = 30_000;
// The update chip: the page asks once a minute, and the host counts again at most every five, so a poll is one request.
const UPDATE_EVERY_MS = 60_000;

export async function boot({ store, actions }: Console): Promise<void> {
  const { state } = store;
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

  // The URL names the open view; opening a view writes the URL.
  function writeRoute(push: boolean) {
    const hash = formatRoute(state.view);
    if (location.hash === hash) return;
    if (push) history.pushState(null, "", hash);
    else history.replaceState(null, "", hash);
  }

  // With no route named, the Inbox is the first screen: Main docked on the desktop, full screen on the phone.
  const named = parseRoute(location.hash);
  const first = firstScreen(named === undefined ? undefined : await actions.resolve(named));
  if (first.mainWide) actions.setMainWide(true);
  actions.open(first.view);
  writeRoute(false);
  store.on("view", () => writeRoute(true));
  const followHash = hashFollower({
    hash: () => location.hash,
    resolve: actions.resolve,
    shown: () => state.view,
    open: actions.open,
    write: () => writeRoute(false),
  });
  window.addEventListener("hashchange", () => void followHash());
}
