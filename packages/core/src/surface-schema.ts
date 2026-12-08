import { SURFACE_CATALOGS, type ReportSurface, type SurfaceCatalogId, type SurfaceLimits } from "@pivot/extension-api";
import { isRecord } from "./type-guards.ts";

// The catalog contract a stored surface must satisfy. The core writes these surfaces itself, so a failure here is a
// tampered or older stored value: the reader drops the whole surface instead of drawing half of it. The renderer keeps
// the same component names and the same three-message order; nan extra component is a page fallback, not a partial card.

export const SURFACE_LIMITS: SurfaceLimits = {
  bytes: 64 * 1024,
  components: 128,
  depth: 8,
  dataNodes: 2_000,
};

// The shape a surface id and a component id may take. The page keys surfaces and components by them.
export const SURFACE_ID = /^[A-Za-z0-9:_-]{1,64}$/;
const COMPONENT_ID = /^[A-Za-z0-9._:-]{1,64}$/;

export type SurfaceCatalogName = "report" | "interview";

type Catalog = {
  readonly id: SurfaceCatalogId;
  readonly root: string;
  readonly props: Readonly<Record<string, readonly string[]>>;
};

const REPORT: Catalog = {
  id: SURFACE_CATALOGS.report,
  root: "Report",
  props: {
    Report: ["children"],
    Lead: ["text"],
    How: ["text"],
    Changed: ["lines", "files"],
    Picture: ["picture"],
    Commands: ["items"],
    Evidence: ["text"],
    Next: ["question", "options"],
    Differences: ["text"],
  },
};

const INTERVIEW: Catalog = {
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
const CATALOGS: Readonly<Record<SurfaceCatalogName, Catalog>> = { report: REPORT, interview: INTERVIEW };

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

/**
 * The stored surface if it still satisfies Pivot's catalog and limits, else `undefined`. The message order, the two
 * ids, every component name and prop, every binding, the component graph and the size are all checked; one failure
 * drops the surface whole.
 */
export function checkSurface(value: unknown, name: SurfaceCatalogName): ReportSurface | undefined {
  const catalog = CATALOGS[name];
  if (!isRecord(value) || !onlyKeys(value, ["messages"])) return undefined;
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > SURFACE_LIMITS.bytes) return undefined;
  const messages = value.messages;
  if (!Array.isArray(messages) || messages.length !== 3) return undefined;
  const [create, update, data] = messages;
  if (!isRecord(create) || !onlyKeys(create, ["version", "createSurface"]) || create.version !== "1.0") return undefined;
  if (!isRecord(update) || !onlyKeys(update, ["version", "updateComponents"]) || update.version !== "1.0") return undefined;
  if (!isRecord(data) || !onlyKeys(data, ["version", "updateDataModel"]) || data.version !== "1.0") return undefined;

  const created = create.createSurface;
  if (!isRecord(created) || !onlyKeys(created, ["surfaceId", "catalogId"])) return undefined;
  if (typeof created.surfaceId !== "string" || !SURFACE_ID.test(created.surfaceId) || created.catalogId !== catalog.id) return undefined;
  const surfaceId = created.surfaceId;

  const changed = update.updateComponents;
  if (!isRecord(changed) || !onlyKeys(changed, ["surfaceId", "components"]) || changed.surfaceId !== surfaceId) return undefined;
  if (!Array.isArray(changed.components) || changed.components.length === 0 || changed.components.length > SURFACE_LIMITS.components) return undefined;

  const model = data.updateDataModel;
  if (!isRecord(model) || !onlyKeys(model, ["surfaceId", "path", "value"]) || model.surfaceId !== surfaceId) return undefined;
  if (model.path !== "/" || !isRecord(model.value)) return undefined;
  const dataValue = model.value;
  if (countNodes(dataValue) > SURFACE_LIMITS.dataNodes) return undefined;

  const components = new Map<string, Record<string, unknown>>();
  for (const item of changed.components) {
    if (!isRecord(item) || typeof item.id !== "string" || !COMPONENT_ID.test(item.id) || typeof item.component !== "string") return undefined;
    const allowed = catalog.props[item.component];
    if (allowed === undefined || components.has(item.id)) return undefined;
    for (const key of Object.keys(item)) {
      if (key !== "id" && key !== "component" && !allowed.includes(key)) return undefined;
    }
    if (!bindingsResolve(item, dataValue)) return undefined;
    components.set(item.id, item);
  }
  const root = components.get("root");
  if (root === undefined || root.component !== catalog.root) return undefined;
  if (!childrenOf(root, dataValue) || !graphOk("root", components, dataValue)) return undefined;
  return { messages: [create, update, data] as unknown as ReportSurface["messages"] };
}
