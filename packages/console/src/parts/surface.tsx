// The A2UI frame every Pivot surface shares: read the stored three messages, resolve their @path bindings against the
// data model, and drop the whole surface when anything is outside the catalog. A catalog supplies a component registry;
// the frame never draws a component itself, so a new surface adds a registry, not a second renderer.
import { createContext, Fragment, useContext, useMemo, type ReactNode } from "react";
import { plainEmphasis, viewRenderer } from "@pivot/extension-api/render";
import { EMPHASIS_LEVEL_LABELS, statusEmphasis, type EmphasisFact, type EmphasisLevel } from "@pivot/extension-api/emphasis";
import { SURFACE_LIMITS } from "@pivot/extension-api/surface";
import type { SurfaceComponent, SurfaceMessages, SurfacePath, SurfaceUnreadable, SurfaceValue } from "../state/types.ts";

const tones = {
  ok: "bg-ok/10 text-ok", fail: "bg-error/10 text-error", attention: "bg-warn/15 text-warn",
  consequence: "bg-error text-paper", work: "bg-brand/10 text-brand", ownership: "bg-brand text-on-brand", context: "bg-soft text-ink",
};
/** The tone a marker of each level draws in, so a surface's own state word takes the same one. */
export const EMPHASIS_TONES: Readonly<Record<EmphasisLevel, string>> = tones;

/** Render validated semantic views as React elements in declared order. */
export function reactViews(catalogs: unknown) {
  return viewRenderer<ReactNode>(catalogs, ({ role, level }, content, id) => {
    const body = role === "list" && Array.isArray(content)
      ? <ul>{content.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: ordered children in a fixed snapshot.
        <li key={index}>{item}</li>
      ))}</ul> : content;
    if (!level) return <Fragment key={id}>{body}</Fragment>;
    return <strong key={id} data-level={level} className={`rounded-sm px-1.5 py-0.5 text-[0.9em] ${tones[level]}`}>
      <span className="sr-only">{EMPHASIS_LEVEL_LABELS[level]} </span>{body}
    </strong>;
  });
}

/** Suspend prose markers inside links. */
export const ProseViews = createContext<ReturnType<typeof reactViews> | undefined>(undefined);

/** True when an active catalog draws markers at `level`; a surface's own state word then takes the same emphasis. */
export function useEmphasisLevel(level: EmphasisLevel | undefined): boolean {
  const views = useContext(ProseViews);
  return level !== undefined && views?.hasLevel(level) === true;
}

/** The level and tone a status word takes when an active catalog draws that level; absent when it draws plain. */
export function useStatusEmphasis(state: string): { readonly level: EmphasisLevel | undefined; readonly tone: string | undefined } {
  const fact: EmphasisFact | undefined = statusEmphasis(state);
  const emphasized = useEmphasisLevel(fact?.level);
  return emphasized && fact !== undefined ? { level: fact.level, tone: EMPHASIS_TONES[fact.level] } : { level: undefined, tone: undefined };
}

/** Keep a catalog snapshot for the conversation. */
export function LiveViews({ catalogs, children }: { catalogs: unknown; children?: ReactNode }) {
  const views = useMemo(() => reactViews(catalogs), [catalogs]);
  return <ProseViews.Provider value={views}>{children}</ProseViews.Provider>;
}

/** Read only a plain Markdown text token. Pivot's own fallback markers read as their plain label without a catalog. */
export function ProseText({ text }: { text: string }) {
  const views = useContext(ProseViews);
  return views === undefined ? plainEmphasis(text) : views.prose(text);
}

export interface Surface {
  readonly data: SurfaceValue;
  readonly components: ReadonlyMap<string, SurfaceComponent>;
}

export interface ComponentProps<T> {
  readonly surface: Surface;
  readonly component: SurfaceComponent;
  readonly context: T;
  /** Draws a child by component id, through this surface's registry. `nested` tells the child it sits inside a parent
   * component that already names it, so it draws its content without a second heading. */
  readonly render: (id: string, nested?: boolean) => ReactNode;
  /** True when this component was drawn by a parent that already names it. */
  readonly nested?: boolean;
}

/** One catalog component's draw function. The catalog contract in `@pivot/extension-api/surface` owns its props. */
export interface SurfaceComponentDraw<T> {
  readonly draw: (props: ComponentProps<T>) => ReactNode;
}

/** A catalog's components, by the name the core wrote. The frame falls back whole on a name not in this map. */
export type SurfaceRegistry<T> = Readonly<Record<string, SurfaceComponentDraw<T>>>;

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isPath = (value: unknown): value is SurfacePath => isRecord(value) && typeof value["@path"] === "string";
export const asText = (value: unknown): string => (typeof value === "string" ? value : "");
export const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** One path in the data model. The core wrote absolute pointers; a relative or malformed one resolves to nothing. */
export function valueAt(data: SurfaceValue, path: string): SurfaceValue | undefined {
  if (path === "" || path === "/") return data;
  if (!path.startsWith("/")) return undefined;
  let current: SurfaceValue | undefined = data;
  for (const segment of path.slice(1).split("/")) {
    const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) {
      const index = /^\d+$/.test(key) ? Number(key) : -1;
      current = index >= 0 ? current[index] : undefined;
    } else if (isRecord(current)) {
      current = current[key] as SurfaceValue | undefined;
    } else return undefined;
  }
  return current;
}

export function resolve(surface: Surface, value: unknown): unknown {
  if (isPath(value)) return valueAt(surface.data, value["@path"]);
  return value;
}

/** Every node in the data model, by the core's counting rule: one per object or array plus its members. */
function countNodes(value: unknown): number {
  if (Array.isArray(value)) return 1 + value.reduce<number>((total, item) => total + countNodes(item), 0);
  if (isRecord(value)) return 1 + Object.values(value).reduce<number>((total, item) => total + countNodes(item), 0);
  return 1;
}

/** Why a stored surface does not read. The frame draws the whole-surface fallback and traces this reason. */
type SurfaceRefusal =
  | { readonly reason: "messages" }
  | { readonly reason: "bytes"; readonly bytes: number }
  | { readonly reason: "catalog"; readonly found: string }
  | { readonly reason: "dataModel"; readonly detail: string }
  | { readonly reason: "components"; readonly count: number }
  | { readonly reason: "component"; readonly name: string }
  | { readonly reason: "binding"; readonly component: string; readonly path: string }
  | { readonly reason: "graph" };

/** A stored surface read, or why it did not: both name the surface and the catalog for the fallback's trace. */
type SurfaceReading =
  | { readonly ok: true; readonly surface: Surface; readonly surfaceId: string; readonly catalogId: string }
  | { readonly ok: false; readonly refusal: SurfaceRefusal; readonly surfaceId: string; readonly catalogId: string };

const describe = (refusal: SurfaceRefusal): string => {
  switch (refusal.reason) {
    case "messages":
    case "graph":
      return refusal.reason;
    case "bytes":
      return `bytes:${refusal.bytes}`;
    case "catalog":
      return `catalog:${refusal.found}`;
    case "dataModel":
      return `data-model:${refusal.detail}`;
    case "components":
      return `components:${refusal.count}`;
    case "component":
      return `component:${refusal.name}`;
    case "binding":
      return `binding:${refusal.component}${refusal.path}`;
  }
};

// A row redraws on every store change. One trace per surface and reason is the signal; a warning per frame is noise.
const TRACED = new Set<string>();

/** One line in the browser console: the trace a fallback leaves outside the page. */
function traceFallback(trace: { readonly report?: string; readonly surfaceId: string; readonly catalogId: string; readonly reason: string }): void {
  // The Report the row draws is the identity: two unreadable Reports whose stored ids could not be read are still two
  // traces, and a redraw of one Report is one.
  const key = `${trace.report ?? trace.surfaceId}\u0000${trace.catalogId}\u0000${trace.reason}`;
  if (TRACED.has(key)) return;
  TRACED.add(key);
  console.warn(`[pivot console] surface fallback surface=${trace.surfaceId} catalog=${trace.catalogId} reason=${trace.reason}${trace.report === undefined ? "" : ` report=${trace.report}`}`);
}

/**
 * The stored surface read, or why the frame draws its fallback: three messages, the one catalog this page knows, known
 * components, every binding resolved, and the root reaching each child inside the core's limits.
 */
function inspectSurfaceMessages(messages: SurfaceMessages | undefined, catalogId: string, known: readonly string[]): SurfaceReading {
  const created = messages?.find((message) => message.createSurface !== undefined)?.createSurface;
  const surfaceId = created?.surfaceId ?? "unknown";
  const stored = created?.catalogId ?? catalogId;
  const refuse = (refusal: SurfaceRefusal): SurfaceReading => ({ ok: false, refusal, surfaceId, catalogId: stored });
  if (messages === undefined || messages.length !== 3) return refuse({ reason: "messages" });
  const bytes = new TextEncoder().encode(JSON.stringify({ messages })).length;
  if (bytes > SURFACE_LIMITS.bytes) return refuse({ reason: "bytes", bytes });
  const update = messages.find((message) => message.updateComponents !== undefined)?.updateComponents;
  const data = messages.find((message) => message.updateDataModel !== undefined)?.updateDataModel;
  if (created === undefined || update === undefined || data === undefined) return refuse({ reason: "messages" });
  if (created.catalogId !== catalogId) return refuse({ reason: "catalog", found: created.catalogId });
  if (update.surfaceId !== created.surfaceId || data.surfaceId !== created.surfaceId) return refuse({ reason: "messages" });
  // The core writes one absolute pointer at the root. A relative path or a non-object model is not a surface either
  // validator can use, so the page refuses it here instead of reading `value` and drawing from a different rule.
  if (data.path !== "/") return refuse({ reason: "dataModel", detail: "path" });
  if (!isRecord(data.value)) return refuse({ reason: "dataModel", detail: "value" });
  const dataValue = data.value;
  const nodes = countNodes(dataValue);
  if (nodes > SURFACE_LIMITS.dataNodes) return refuse({ reason: "dataModel", detail: `nodes:${nodes}` });

  const components = new Map<string, SurfaceComponent>();
  for (const component of update.components) {
    if (components.has(component.id)) return refuse({ reason: "graph" });
    if (!known.includes(component.component)) return refuse({ reason: "component", name: component.component });
    components.set(component.id, component);
  }
  if (components.size === 0 || components.size > SURFACE_LIMITS.components) return refuse({ reason: "components", count: components.size });
  if (!components.has("root")) return refuse({ reason: "graph" });
  // Every binding the core wrote must resolve. A surface with a dangling path is not half-drawn: it is dropped whole.
  for (const component of components.values()) {
    for (const value of Object.values(component)) {
      if (isPath(value) && valueAt(dataValue, value["@path"]) === undefined) {
        return refuse({ reason: "binding", component: component.id, path: value["@path"] });
      }
    }
  }
  // The root must reach every component it names; a missing child is the whole surface's problem, not one section's.
  // Depths start at 1, the way the core counts them, so a graph the core would refuse is not accepted here.
  const seen = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    if (depth > SURFACE_LIMITS.depth || seen.has(id)) return false;
    const component = components.get(id);
    if (component === undefined) return false;
    seen.add(id);
    const children = resolve({ data: dataValue, components }, component.children);
    if (children === undefined) return true;
    if (!Array.isArray(children) || children.some((child) => typeof child !== "string")) return false;
    return children.every((child) => visit(child, depth + 1));
  };
  if (!visit("root", 1)) return refuse({ reason: "graph" });
  return { ok: true, surface: { data: dataValue, components }, surfaceId, catalogId: stored };
}

// A stored surface never changes: the server re-sends the same message array and a row redraws on every store change,
// so one reading is kept per array. The catalog and the registry names are part of the key, because one frame may draw
// more than one catalog and a test may read the same messages against another registry.
const READINGS = new WeakMap<SurfaceMessages, { readonly catalogId: string; readonly known: string; readonly reading: SurfaceReading }>();

function readSurfaceMessages(messages: SurfaceMessages | undefined, catalogId: string, known: readonly string[]): SurfaceReading {
  const knownKey = known.join("\u0000");
  const cached = messages === undefined ? undefined : READINGS.get(messages);
  if (cached !== undefined && cached.catalogId === catalogId && cached.known === knownKey) return cached.reading;
  const reading = inspectSurfaceMessages(messages, catalogId, known);
  if (messages !== undefined) READINGS.set(messages, { catalogId, known: knownKey, reading });
  return reading;
}

/** The surface a stored message list carries, or `undefined` when it is not one this page can draw. */
export function readSurface(messages: SurfaceMessages | undefined, catalogId: string, known: readonly string[]): Surface | undefined {
  const reading = readSurfaceMessages(messages, catalogId, known);
  return reading.ok ? reading.surface : undefined;
}

/** Draws one surface through its catalog, or the fallback as a whole when the stored messages do not read. */
export function SurfaceFrame<T>(props: {
  readonly messages: SurfaceMessages | undefined;
  readonly catalogId: string;
  readonly registry: SurfaceRegistry<T>;
  readonly context: T;
  readonly fallback: ReactNode;
  /** The core already refused the stored surface: its id and why. The frozen payload is never read or drawn. */
  readonly unreadable?: SurfaceUnreadable;
  /** The Report's own key, so the trace names one Report when the stored surface id is gone. */
  readonly traceKey?: string;
}): ReactNode {
  if (props.unreadable !== undefined) {
    traceFallback({ surfaceId: props.unreadable.surfaceId ?? "unknown", catalogId: props.catalogId, reason: props.unreadable.reason, ...(props.traceKey === undefined ? {} : { report: props.traceKey }) });
    return props.fallback;
  }
  const reading = readSurfaceMessages(props.messages, props.catalogId, Object.keys(props.registry));
  if (!reading.ok) {
    traceFallback({ surfaceId: reading.surfaceId, catalogId: reading.catalogId, reason: describe(reading.refusal), ...(props.traceKey === undefined ? {} : { report: props.traceKey }) });
    return props.fallback;
  }
  const surface = reading.surface;
  const render = (id: string, nested?: boolean): ReactNode => {
    const component = surface.components.get(id);
    if (component === undefined) return null;
    const entry = props.registry[component.component];
    return entry === undefined ? null : entry.draw({ surface, component, context: props.context, render, ...(nested === true ? { nested: true } : {}) });
  };
  return render("root");
}
