import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { boot } from "./boot.ts";
import { ConsoleProvider } from "./lib/console.tsx";
import { createActions, savedChoices } from "./state/actions/index.ts";
import { createClient } from "./state/client.ts";
import { createStore, initialState } from "./state/store.ts";
import "./index.css";

const store = createStore(initialState(savedChoices(localStorage)));
const client = createClient({ fetch: (...args) => fetch(...args), EventSource, origin: location.origin });
const actions = createActions({ store, client, storage: localStorage, setTimeout: (fn, ms) => setTimeout(fn, ms), randomId: () => crypto.randomUUID(), copy: (text) => navigator.clipboard.writeText(text), reload: () => location.reload() });
const console = { store, actions };

await boot(console);
const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("Missing console root");
rootElement.className = "h-full";
createRoot(rootElement).render(
  <ConsoleProvider value={console}>
    <App />
  </ConsoleProvider>,
);
