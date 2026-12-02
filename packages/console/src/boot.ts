import type { Console } from "./lib/console.tsx";
import { firstScreen } from "./state/frame.ts";
import { formatRoute, parseRoute } from "./state/route.ts";
import { MAIN, sameView } from "./state/store.ts";

const HEALTH_EVERY_MS = 30_000;

export async function boot({ store, actions }: Console): Promise<void> {
  const { state } = store;
  window.addEventListener("focus", () => void actions.refreshTickets());
  setInterval(() => void actions.refreshHealth(), HEALTH_EVERY_MS);

  await actions.refreshTickets();
  // Main's entries are how the page hears that the Tickets changed.
  actions.followTicketChanges();
  void actions.refreshHealth();
  void actions.refreshAccess();

  // The URL names the open view; opening a view writes the URL.
  function writeRoute(push: boolean) {
    const hash = formatRoute(state.view);
    if (location.hash === hash) return;
    if (push) history.pushState(null, "", hash);
    else history.replaceState(null, "", hash);
  }

  // With no route named, Main opens enlarged on the desktop and full screen on the phone.
  const named = parseRoute(location.hash);
  const first = firstScreen(named === undefined ? undefined : await actions.resolve(named));
  if (first.mainWide) actions.setMainWide(true);
  actions.open(first.view);
  writeRoute(false);
  store.on("view", () => writeRoute(true));
  window.addEventListener("hashchange", async () => {
    const view = await actions.resolve(parseRoute(location.hash) ?? MAIN);
    if (!sameView(view, state.view)) actions.open(view);
    writeRoute(false);
  });
}
