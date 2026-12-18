// The one gate a stored Pivot surface passes: three A2UI v1.0 messages, the catalog's strict Zod component schemas
// (`PayloadValidator`), the component graph (`SurfaceComponentsModel.validateTopology`, depth 8), Pivot's own caps and
// its rule that every `@path` binding resolves. A surface stored before the UAX #31 ids is read with its component ids
// normalized; the normalized messages are what the gate serves and what the page draws.

import { ComponentModel, PayloadValidator, STRICT_VALIDATION, SurfaceComponentsModel } from "@a2ui/web_core";
import { SURFACE_LIMITS, type SurfaceCatalogName } from "@pivot/extension-api/surface";
import { CATALOGS, CATALOG_ROOTS } from "./catalogs.ts";
import { normalizeSurfaceIds } from "./ids.ts";
import type { ReportSurface, SurfaceMessage } from "./wire.ts";

/** The shape a surface id may take. The page keys surfaces and components by it. */
export const SURFACE_ID = /^[A-Za-z0-9:_-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
};

const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

type Found = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

// One RFC 6901 JSON Pointer in a stored data model. A malformed escape or a missing member resolves to nothing, which
// makes the whole surface unreadable rather than a section that silently disappears.
function at(data: unknown, path: string): Found {
  let current = data;
  for (const raw of path.slice(1).split("/")) {
    if (/~(?:[^01]|$)/.test(raw)) return { ok: false };
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key)) return { ok: false };
      const index = Number(key);
      if (index >= current.length) return { ok: false };
      current = current[index];
    } else if (isRecord(current)) {
      if (!Object.hasOwn(current, key)) return { ok: false };
      current = current[key];
    } else return { ok: false };
  }
  return { ok: true, value: current };
}

/** Every binding in a component (or nested in a prop) must name a value the data model holds. */
function bindingsResolve(value: unknown, data: unknown): boolean {
  if (Array.isArray(value)) return value.every((item) => bindingsResolve(item, data));
  if (!isRecord(value)) return true;
  if (Object.hasOwn(value, "@path")) {
    const path = value["@path"];
    return Object.keys(value).length === 1 && typeof path === "string" && path.startsWith("/") && at(data, path).ok;
  }
  return Object.values(value).every((item) => bindingsResolve(item, data));
}

function countNodes(value: unknown): number {
  if (Array.isArray(value)) return 1 + value.reduce<number>((total, item) => total + countNodes(item), 0);
  if (isRecord(value)) return 1 + Object.values(value).reduce<number>((total, item) => total + countNodes(item), 0);
  return 1;
}

/** Why a surface cannot be served: it is over a cap, or it is not the catalog's shape at all. */
export type SurfaceRefusal = "limits" | "invalid";

/** The stored surface, or the reason it cannot be served. */
export type SurfaceInspection = { readonly surface: ReportSurface } | { readonly reason: SurfaceRefusal };

const LIMITS = { reason: "limits" } as const;
const INVALID = { reason: "invalid" } as const;

/**
 * The stored surface, or why it cannot be served. The message order, the catalog's strict component schemas, the
 * component graph, Pivot's caps and every `@path` binding are checked; one failure refuses the surface whole. A
 * component id from before the UAX #31 ids (`block-0`, `q12.1`) is normalized first, and the normalized messages are
 * what the surface returns. The distinction matters at the write boundary: a valid Report whose optional surface is
 * merely over a cap is stored without it, while a surface that does not match the catalog can only come from broken
 * data.
 */
export function inspectSurface(value: unknown, name: SurfaceCatalogName): SurfaceInspection {
  const catalog = CATALOGS[name];
  if (!isRecord(value) || !onlyKeys(value, ["messages"])) return INVALID;
  if (bytesOf(value) > SURFACE_LIMITS.bytes) return LIMITS;
  if (!Array.isArray(value.messages) || value.messages.length !== 3) return INVALID;
  const normalized = normalizeSurfaceIds(value.messages as SurfaceMessage[]);
  const [create, update, data] = normalized as unknown as [unknown, unknown, unknown];
  if (!isRecord(create) || !onlyKeys(create, ["version", "createSurface"]) || create.version !== "1.0") return INVALID;
  if (!isRecord(update) || !onlyKeys(update, ["version", "updateComponents"]) || update.version !== "1.0") return INVALID;
  if (!isRecord(data) || !onlyKeys(data, ["version", "updateDataModel"]) || data.version !== "1.0") return INVALID;

  const created = create.createSurface;
  if (!isRecord(created) || !onlyKeys(created, ["surfaceId", "catalogId"])) return INVALID;
  if (typeof created.surfaceId !== "string" || !SURFACE_ID.test(created.surfaceId) || created.catalogId !== catalog.id) return INVALID;
  const surfaceId = created.surfaceId;

  const changed = update.updateComponents;
  if (!isRecord(changed) || !onlyKeys(changed, ["surfaceId", "components"]) || changed.surfaceId !== surfaceId) return INVALID;
  if (!Array.isArray(changed.components) || changed.components.length === 0) return INVALID;
  if (changed.components.length > SURFACE_LIMITS.components) return LIMITS;

  const model = data.updateDataModel;
  if (!isRecord(model) || !onlyKeys(model, ["surfaceId", "path", "value"]) || model.surfaceId !== surfaceId) return INVALID;
  if (model.path !== "/" || !isRecord(model.value)) return INVALID;
  const dataValue = model.value;
  if (countNodes(dataValue) > SURFACE_LIMITS.dataNodes) return LIMITS;

  const components = new Map<string, Record<string, unknown>>();
  for (const item of changed.components) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.component !== "string") return INVALID;
    if (components.has(item.id) || !catalog.components.has(item.component)) return INVALID;
    if (!bindingsResolve(item, dataValue)) return INVALID;
    components.set(item.id, item);
  }
  const root = components.get("root");
  if (root === undefined || root.component !== CATALOG_ROOTS[name]) return INVALID;

  try {
    const validator = new PayloadValidator(catalog, STRICT_VALIDATION);
    for (const component of changed.components) validator.validateComponent(component as Record<string, unknown>, undefined, {});
    const topology = new SurfaceComponentsModel(catalog);
    for (const component of components.values()) {
      const { id, component: type, ...properties } = component as { id: string; component: string } & Record<string, unknown>;
      topology.addComponent(new ComponentModel(id, type, properties, catalog));
    }
    topology.validateTopology({ maxDepth: SURFACE_LIMITS.depth, allowMissingRoot: false, allowDanglingReferences: false, allowOrphanComponents: false });
  } catch {
    return INVALID;
  }
  return { surface: { messages: normalized } };
}

/** The stored surface if it still satisfies Pivot's catalog and limits, else `undefined`. */
export function checkSurface(value: unknown, name: SurfaceCatalogName): ReportSurface | undefined {
  const checked = inspectSurface(value, name);
  return "surface" in checked ? checked.surface : undefined;
}
