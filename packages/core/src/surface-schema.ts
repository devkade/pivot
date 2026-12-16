import { SURFACE_CATALOGS, type ContributionLimits, type ReportSurface, type SurfaceCatalogId, type SurfaceLimits } from "@pivot/extension-api";
import { isRecord } from "./type-guards.ts";
import { createViewReader } from "./view.ts";

// The catalog contract a stored surface must satisfy. The core writes these surfaces itself, so a failure here is a
// tampered or older stored value: the reader drops the whole surface instead of drawing half of it. The renderer keeps
// the same component names and the same three-message order; nan extra component is a page fallback, not a partial card.

export const SURFACE_LIMITS: SurfaceLimits = {
  bytes: 64 * 1024,
  components: 128,
  depth: 8,
  dataNodes: 2_000,
};

/** Live views share the stored surface caps. The Host supplies its request bounds. */
export function viewReader(bounds: Pick<ContributionLimits, "id" | "text" | "body">) {
  return createViewReader({ ...bounds, ...SURFACE_LIMITS });
}

// The shape a surface id and a component id may take. The page keys surfaces and components by them.
export const SURFACE_ID = /^[A-Za-z0-9:_-]{1,64}$/;
const COMPONENT_ID = /^[A-Za-z0-9._:-]{1,64}$/;

export type SurfaceCatalogName = "report" | "interview";

/** One catalog's contract: its wire id, its root component, and the props each component declares. */
export type SurfaceCatalogContract = {
  readonly id: SurfaceCatalogId;
  readonly root: string;
  readonly props: Readonly<Record<string, readonly string[]>>;
};

const REPORT: SurfaceCatalogContract = {
  id: SURFACE_CATALOGS.report,
  root: "Report",
  props: {
    Report: ["children"],
    Lead: ["text"],
    // A body's prose block: Markdown, drawn in the author's order rather than under a fixed section title.
    Prose: ["text"],
    How: ["text"],
    Changed: ["lines", "files"],
    Picture: ["picture"],
    Commands: ["items"],
    BeforeAfter: ["before", "after", "beforeLabel", "afterLabel"],
    Observation: ["claim", "raw"],
    Unavailable: ["text"],
    Evidence: ["text"],
    Next: ["question", "options"],
    Differences: ["text"],
  },
};

const INTERVIEW: SurfaceCatalogContract = {
  id: SURFACE_CATALOGS.interview,
  root: "Interview",
  props: {
    Interview: ["title", "children"],
    Question: ["questionId", "kind", "text", "options", "selection", "value", "input", "state", "blocking", "required", "recommended"],
    Option: ["key", "label", "result", "recommended", "preview"],
    FreeText: ["questionId", "value", "placeholder"],
    AnswerState: ["state", "answeredAt", "by"],
    Submit: ["label", "enabled"],
  },
};

// The board catalog (`pivot.board.v1`) is declared in the wire types for #166; its component contract lands with that phase.
// Exported because the page's registry is a second statement of the same contract: `packages/console/test/report-catalog.test.ts`
// compares the two and fails when a component or a prop exists on one side only.
export const SURFACE_CATALOG_CONTRACTS: Readonly<Record<SurfaceCatalogName, SurfaceCatalogContract>> = { report: REPORT, interview: INTERVIEW };

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
};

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

function resolve(value: unknown, data: unknown): unknown {
  if (isRecord(value) && Object.hasOwn(value, "@path") && typeof value["@path"] === "string") {
    const found = at(data, value["@path"]);
    return found.ok ? found.value : undefined;
  }
  return value;
}

function childrenOf(component: Record<string, unknown>, data: unknown): string[] | undefined {
  if (!Object.hasOwn(component, "children")) return undefined;
  const value = resolve(component.children, data);
  return Array.isArray(value) && value.every((child) => typeof child === "string") ? (value as string[]) : undefined;
}

/** The root must reach every component it names, with no cycle and no path longer than the depth limit. */
function graphOk(root: string, components: ReadonlyMap<string, Record<string, unknown>>, data: unknown): boolean {
  const path = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    if (depth > SURFACE_LIMITS.depth || path.has(id)) return false;
    const component = components.get(id);
    if (component === undefined) return false;
    path.add(id);
    const children = childrenOf(component, data) ?? [];
    const ok = children.every((child) => visit(child, depth + 1));
    path.delete(id);
    return ok;
  };
  return visit(root, 1);
}

function countNodes(value: unknown): number {
  if (Array.isArray(value)) return 1 + value.reduce<number>((total, item) => total + countNodes(item), 0);
  if (isRecord(value)) return 1 + Object.values(value).reduce<number>((total, item) => total + countNodes(item), 0);
  return 1;
}

/** Why a surface cannot be served: it is over a cap, or it is not the catalog's shape at all. */
type SurfaceRefusal = "limits" | "invalid";
type SurfaceInspection = { readonly surface: ReportSurface } | { readonly reason: SurfaceRefusal };

const LIMITS = { reason: "limits" } as const;
const INVALID = { reason: "invalid" } as const;

/**
 * The stored surface, or why it cannot be served. The message order, the ids, every component name and prop, every
 * binding, the component graph and the limits are all checked; one failure refuses the surface whole. The distinction
 * matters at the write boundary: a valid Report whose optional surface is merely over a cap is stored without it,
 * while a surface that does not match the catalog can only come from broken data.
 */
export function inspectSurface(value: unknown, name: SurfaceCatalogName): SurfaceInspection {
  const catalog = SURFACE_CATALOG_CONTRACTS[name];
  if (!isRecord(value) || !onlyKeys(value, ["messages"])) return INVALID;
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > SURFACE_LIMITS.bytes) return LIMITS;
  const messages = value.messages;
  if (!Array.isArray(messages) || messages.length !== 3) return INVALID;
  const [create, update, data] = messages;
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
    if (!isRecord(item) || typeof item.id !== "string" || !COMPONENT_ID.test(item.id) || typeof item.component !== "string") return INVALID;
    const allowed = catalog.props[item.component];
    if (allowed === undefined || components.has(item.id)) return INVALID;
    for (const key of Object.keys(item)) {
      if (key !== "id" && key !== "component" && !allowed.includes(key)) return INVALID;
    }
    if (!bindingsResolve(item, dataValue)) return INVALID;
    components.set(item.id, item);
  }
  const root = components.get("root");
  if (root === undefined || root.component !== catalog.root) return INVALID;
  if (!childrenOf(root, dataValue) || !graphOk("root", components, dataValue)) return INVALID;
  return { surface: { messages: [create, update, data] as unknown as ReportSurface["messages"] } };
}

/** The stored surface if it still satisfies Pivot's catalog and limits, else `undefined`. */
export function checkSurface(value: unknown, name: SurfaceCatalogName): ReportSurface | undefined {
  const checked = inspectSurface(value, name);
  return "surface" in checked ? checked.surface : undefined;
}
