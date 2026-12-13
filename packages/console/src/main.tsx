import { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { boot, reloadConsole } from "./boot.ts";
import { ConsoleProvider } from "./lib/console.tsx";
import { createActions, savedChoices } from "./state/actions/index.ts";
import { readResume } from "./state/actions/saved.ts";
import { createClient } from "./state/client.ts";
import { createStore, initialState } from "./state/store.ts";
import { applyTheme } from "./state/theme.ts";
import "./index.css";

// The saved layout and the URL restore the two tab areas before the first paint; the entry's own mark tells a reload of
// an emptied workspace from a fresh link.
const entry: unknown = history.state;
const emptyWorkspace = typeof entry === "object" && entry !== null && "emptyWorkspace" in entry && entry.emptyWorkspace === true;
const resume = readResume(entry, location.hash);
const saved = savedChoices(localStorage, { hash: location.hash, emptyWorkspace, resume });
// Before the first paint, so a dark system or a held scheme never flashes the other one.
applyTheme(saved.theme ?? "system");
const store = createStore(initialState(saved));
const client = createClient({ fetch: (...args) => fetch(...args), EventSource, origin: location.origin });
const actions = createActions({ store, client, storage: localStorage, drafts: sessionStorage, setTimeout: (fn, ms) => setTimeout(fn, ms), randomId: () => crypto.randomUUID(), copy: (text) => navigator.clipboard.writeText(text), reload: (version) => reloadConsole(store, version) });
const console = { store, actions };

await boot(console, resume);
const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("Missing console root");
rootElement.className = "h-full";
function Booted() {
  useLayoutEffect(() => { window.dispatchEvent(new Event("pivot-ready")); }, []);
  return null;
}

createRoot(rootElement).render(
  <ConsoleProvider value={console}>
    <App />
    <Booted />
  </ConsoleProvider>,
);
