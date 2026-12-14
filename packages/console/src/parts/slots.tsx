// Each settings tab owns its subscriptions and DOM until an entry or the served bundle changes.
import type { Panel, Slot } from "@pivot/extension-api/browser";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import type { EntryWeb } from "../state/types.ts";
import { reviewed, type WebSlot } from "./web.ts";
import type { PanelSectionProps } from "./panel-section.ts";

type Api = PanelSectionProps["api"];
type Item = { id: string; package: string; enabled: boolean; web?: EntryWeb<Slot> };
const bundle = new URL(import.meta.url).searchParams.get("v");

// The built-in row and its controls remain outside each boundary.
class Boundary extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? null : this.props.children; }
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function session(container: HTMLElement, module: WebSlot, slot: Pick<Slot, "entry" | "panelKey">, api: Api, fail: () => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const path = `/api/extensions/${encodeURIComponent(slot.entry)}/panels/${encodeURIComponent(slot.panelKey)}`;
  const listeners = new Set<(panel: Panel) => void>();
  let current: Panel | undefined;
  let dispose: (() => void) | undefined;
  let sequence = 0;

  async function request(id: string) {
    const panel = current;
    const intent = panel?.intents.find(ref => ref.id === id);
    if (signal.aborted || !panel || !intent || !window.confirm(`${slot.entry} · ${id}\n${panel.summary}`)) return false;
    try {
      const body = JSON.stringify({ version: "intent/1", entry: slot.entry, revision: panel.revision, id, targetRef: intent.targetRef, requestId: crypto.randomUUID() });
      const post = (step: string) => api<{ status: string }>(`${path}/${step}`, { method: "POST", signal, headers: { "content-type": "application/json" }, body });
      const approval = await post("approve");
      if (signal.aborted || current !== panel || approval.status !== "approved") return false;
      const result = await post("request");
      return !signal.aborted && current === panel && result.status === "accepted";
    } catch {
      if (!signal.aborted) fail();
      return false;
    }
  }

  return {
    async refresh(claim: Slot) {
      if (claim.entry !== slot.entry || claim.panelKey !== slot.panelKey) return;
      const read = ++sequence;
      try {
        const panel = await api<Panel>(path, { signal });
        if (signal.aborted || read !== sequence) return;
        if (panel.version !== "panel/1" || panel.entry !== slot.entry || panel.key !== slot.panelKey) return fail();
        current = freeze(panel);
        if (dispose) {
          for (const listener of listeners) void Promise.resolve(listener(panel)).catch(() => { if (!signal.aborted) fail(); });
        } else {
          dispose = module.mount(container, { snapshot: panel, request, signal, subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          } });
        }
      } catch {
        if (!signal.aborted && read === sequence) fail();
      }
    },
    close() {
      if (signal.aborted) return;
      controller.abort();
      listeners.clear();
      try { dispose?.(); } catch { /* A broken disposer must not unmount the surrounding settings. */ }
      container.replaceChildren();
    },
  };
}

function Mount({ api, module, slot }: { api: Api; module: WebSlot; slot: Slot }) {
  const container = useRef<HTMLElement>(null);
  const active = useRef<ReturnType<typeof session> | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!container.current) return;
    const instance = session(container.current, module, { entry: slot.entry, panelKey: slot.panelKey }, api, () => setFailed(true));
    active.current = instance;
    return () => instance.close();
  }, [api, module, slot.entry, slot.panelKey]);
  useEffect(() => { void active.current?.refresh(slot); }, [slot]);
  if (failed) throw new Error("Extension slot unavailable");
  return <section ref={container} aria-label={`${slot.entry} ${slot.slot} ${slot.key}`} />;
}

/** Mount only reviewed claims for this entry and the exact script running in this tab. */
export function Slots({ item, api }: { item: Item; api: Api }) {
  if (!item.enabled || !bundle || item.web?.digest !== bundle || !Array.isArray(item.web.slots)) return null;
  return item.web.slots.map((slot: Slot) => {
    if (slot.entry !== item.id || slot.version !== "slot/1") return null;
    const module = reviewed.find(m => m.package === item.package && m.version === slot.version && m.slot === slot.slot && m.key === slot.key);
    return module && <Boundary key={`${item.package}:${slot.slot}:${slot.key}:${slot.panelKey}`}><Mount api={api} module={module} slot={slot} /></Boundary>;
  });
}
