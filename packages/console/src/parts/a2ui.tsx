// The A2UI frame every Pivot surface is drawn through, on the official React renderer (`@a2ui/react`). The stored
// messages pass the same `@pivot/a2ui` gate Core read them with — the catalog's strict schemas, the component graph,
// Pivot's caps, every `@path` resolving, and the read-time normalizing of component ids written before UAX #31 — so
// the page draws the surface Core served and refuses the same ones. One `MessageProcessor` per stored message array and
// catalog builds the surface model `<A2uiSurface>` draws; a surface that does not read falls back whole with one trace
// line, never half drawn.
import { useMemo, type Context, type ReactNode } from "react";
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { type Catalog, MessageProcessor, type SurfaceModel } from "@a2ui/web_core";
import { inspectSurface, SURFACE_ID, type SurfaceMessage } from "@pivot/a2ui";
import { SURFACE_CATALOGS, type SurfaceCatalogName } from "@pivot/extension-api/surface";
import type { StoredSurface, SurfaceUnreadable } from "../state/types.ts";

/** One Pivot catalog as the page draws it: its name in `@pivot/a2ui`, and its components with the Console's draws. */
export interface SurfaceCatalog {
  readonly name: SurfaceCatalogName;
  readonly catalog: Catalog<ReactCatalogComponent>;
}

/** The surface model a stored message list names, or why the page cannot draw it. */
type SurfaceReading =
  | { readonly ok: true; readonly model: SurfaceModel<ReactCatalogComponent>; readonly surfaceId: string; readonly catalogId: string }
  | { readonly ok: false; readonly reason: string; readonly surfaceId: string; readonly catalogId: string };

/** The stored messages as the v1.0 wire messages `@pivot/a2ui` names; the gate below checks every one of them. */
const asMessages = (messages: StoredSurface): readonly SurfaceMessage[] => messages as readonly SurfaceMessage[];

/** The surface id the stored messages name, bounded to the shape the core writes, for a trace that names one surface. */
function surfaceIdOf(messages: StoredSurface | undefined): string {
  for (const message of messages === undefined ? [] : asMessages(messages)) {
    if ("createSurface" in message && SURFACE_ID.test(message.createSurface.surfaceId)) return message.createSurface.surfaceId;
  }
  return "unknown";
}

/**
 * The surface model a stored message list names, or why the page cannot draw it. The three messages pass the shared
 * gate first, so the model holds the catalog's own components, the component graph and the data model the core wrote.
 */
function readMessages(messages: StoredSurface, target: SurfaceCatalog): SurfaceReading {
  const catalogId = SURFACE_CATALOGS[target.name];
  const surfaceId = surfaceIdOf(messages);
  const refuse = (reason: string): SurfaceReading => ({ ok: false, reason, surfaceId, catalogId });
  const checked = inspectSurface({ messages: asMessages(messages) }, target.name);
  if (!("surface" in checked)) return refuse(checked.reason);
  try {
    const processor = new MessageProcessor([target.catalog]);
    processor.processMessages(checked.surface.messages as never);
    const model = processor.model.getSurface(surfaceId);
    return model === undefined ? refuse("invalid") : { ok: true, model, surfaceId, catalogId };
  } catch {
    // A component the React catalog does not implement, or a payload the processor refuses: the surface draws nothing.
    return refuse("invalid");
  }
}

// A stored surface never changes: the server re-sends the same message array and a row redraws on every store change,
// so one reading is kept per array and catalog.
const READINGS = new WeakMap<StoredSurface, Map<SurfaceCatalogName, SurfaceReading>>();

/** The stored surface read, or why the frame draws its fallback. Cached per message array and catalog. */
export function readSurface(messages: StoredSurface | undefined, target: SurfaceCatalog): SurfaceReading {
  const catalogId = SURFACE_CATALOGS[target.name];
  if (messages === undefined) return { ok: false, reason: "messages", surfaceId: "unknown", catalogId };
  const cached = READINGS.get(messages)?.get(target.name);
  if (cached !== undefined) return cached;
  const reading = readMessages(messages, target);
  const byCatalog = READINGS.get(messages);
  if (byCatalog === undefined) READINGS.set(messages, new Map([[target.name, reading]]));
  else byCatalog.set(target.name, reading);
  return reading;
}

/** The surface model a stored message list carries, or `undefined` when this page cannot draw it. */
export function surfaceModel(messages: StoredSurface | undefined, target: SurfaceCatalog): SurfaceModel<ReactCatalogComponent> | undefined {
  const reading = readSurface(messages, target);
  return reading.ok ? reading.model : undefined;
}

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
 * Draws one stored surface through its React catalog, or the fallback as a whole when the messages do not read. The
 * Pivot context the components read (the Ticket a picture resolves in, the Interview draft and callbacks) is the one
 * the caller supplies.
 */
export function A2uiFrame<C>(props: {
  readonly messages: StoredSurface | undefined;
  readonly surface: SurfaceCatalog;
  /** The Pivot context the components read. */
  readonly Context: Context<C>;
  readonly value: C;
  readonly fallback: ReactNode;
  /** The core already refused the stored surface: its id and why. The frozen payload is never read or drawn. */
  readonly unreadable?: SurfaceUnreadable;
  /** The Report's own key, so the trace names one Report when the stored surface id is gone. */
  readonly traceKey?: string;
}): ReactNode {
  const { messages, surface, Context, value, fallback, unreadable, traceKey } = props;
  const reading = useMemo(() => (unreadable === undefined ? readSurface(messages, surface) : undefined), [messages, surface, unreadable]);
  if (unreadable !== undefined) {
    traceFallback({ surfaceId: unreadable.surfaceId ?? "unknown", catalogId: SURFACE_CATALOGS[surface.name], reason: unreadable.reason, ...(traceKey === undefined ? {} : { report: traceKey }) });
    return fallback;
  }
  if (reading === undefined || !reading.ok) {
    const failed = reading ?? { ok: false as const, reason: "messages", surfaceId: "unknown", catalogId: SURFACE_CATALOGS[surface.name] };
    traceFallback({ surfaceId: failed.surfaceId, catalogId: failed.catalogId, reason: failed.reason, ...(traceKey === undefined ? {} : { report: traceKey }) });
    return fallback;
  }
  return (
    <Context.Provider value={value}>
      <A2uiSurface surface={reading.model} />
    </Context.Provider>
  );
}
