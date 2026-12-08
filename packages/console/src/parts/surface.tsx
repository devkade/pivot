// The A2UI frame every Pivot surface shares: read the stored three messages, resolve their @path bindings against the
// data model, and drop the whole surface when anything is outside the catalog. A catalog supplies a component registry;
// the frame never draws a component itself, so a new surface adds a registry, not a second renderer.
import type { ReactNode } from "react";
import type { SurfaceComponent, SurfaceMessages, SurfacePath, SurfaceValue } from "../state/types.ts";

const MAX_COMPONENTS = 128;
const MAX_DEPTH = 8;

export interface Surface {
  readonly data: SurfaceValue;
  readonly components: ReadonlyMap<string, SurfaceComponent>;
}

export interface ComponentProps<T> {
  readonly surface: Surface;
  readonly component: SurfaceComponent;
  readonly context: T;
  /** Draws a child by component id, through this surface's registry. */
  readonly render: (id: string) => ReactNode;
}

/** A catalog's components, by the name the core wrote. The frame falls back whole on a name not in this map. */
export type SurfaceRegistry<T> = Readonly<Record<string, (props: ComponentProps<T>) => ReactNode>>;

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

/**
 * The surface a stored message list carries, or `undefined` when it is not the one catalog this page knows: three
 * messages, matching ids, known components, every binding resolved, and the root reaching each child inside the limits.
 */
export function readSurface(messages: SurfaceMessages | undefined, catalogId: string, known: readonly string[]): Surface | undefined {
  if (messages === undefined || messages.length !== 3) return undefined;
  const create = messages.find((message) => message.createSurface !== undefined)?.createSurface;
  const update = messages.find((message) => message.updateComponents !== undefined)?.updateComponents;
  const data = messages.find((message) => message.updateDataModel !== undefined)?.updateDataModel;
  if (create === undefined || update === undefined || data === undefined) return undefined;
  if (create.catalogId !== catalogId || update.surfaceId !== create.surfaceId || data.surfaceId !== create.surfaceId) return undefined;
  const components = new Map<string, SurfaceComponent>();
  for (const component of update.components) {
    if (components.has(component.id) || !known.includes(component.component)) return undefined;
    components.set(component.id, component);
  }
  if (components.size === 0 || components.size > MAX_COMPONENTS || !components.has("root")) return undefined;
  // Every binding the core wrote must resolve. A surface with a dangling path is not half-drawn: it is dropped whole.
  for (const component of components.values()) {
    for (const value of Object.values(component)) {
      if (isPath(value) && valueAt(data.value ?? {}, value["@path"]) === undefined) return undefined;
    }
  }
  // The root must reach every component it names; a missing child is the whole surface's problem, not one section's.
  const seen = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    if (depth > MAX_DEPTH || seen.has(id)) return false;
    const component = components.get(id);
    if (component === undefined) return false;
    seen.add(id);
    const children = resolve({ data: data.value ?? {}, components }, component.children);
    if (children === undefined) return true;
    if (!Array.isArray(children) || children.some((child) => typeof child !== "string")) return false;
    return children.every((child) => visit(child, depth + 1));
  };
  if (!visit("root", 0)) return undefined;
  return { data: data.value ?? {}, components };
}

/** Draws one surface through its catalog, or the fallback as a whole when the stored messages do not read. */
export function SurfaceFrame<T>(props: {
  readonly messages: SurfaceMessages | undefined;
  readonly catalogId: string;
  readonly registry: SurfaceRegistry<T>;
  readonly context: T;
  readonly fallback: ReactNode;
}): ReactNode {
  const surface = readSurface(props.messages, props.catalogId, Object.keys(props.registry));
  const root = surface?.components.get("root");
  if (surface === undefined || root === undefined) return props.fallback;
  const render = (id: string): ReactNode => {
    const component = surface.components.get(id);
    if (component === undefined) return null;
    const draw = props.registry[component.component];
    return draw === undefined ? null : draw({ surface, component, context: props.context, render });
  };
  return render("root");
}
