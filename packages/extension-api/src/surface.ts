// The A2UI wire messages Pivot stores and the page renders. This is the v1.0 subset Pivot uses: a surface is opened,
// its flat component list is sent once, and values are written at a JSON Pointer. There are no functions, no catalog
// fetch and no client-authored action here; the core validates every message before it stores one.
//
// A catalog id is an opaque identifier. The renderer never fetches it; `example.org` is a placeholder, not a request.

export const SURFACE_CATALOGS = {
  report: "https://example.org/pivot/catalogs/report/v1",
  interview: "https://example.org/pivot/catalogs/interview/v1",
  board: "https://example.org/pivot/catalogs/board/v1",
} as const;

export type SurfaceCatalog = keyof typeof SURFACE_CATALOGS;

/** A catalog id as it appears in `createSurface`: one of Pivot's three constants, never a fetched URL. */
export type SurfaceCatalogId = (typeof SURFACE_CATALOGS)[SurfaceCatalog];

/** The counts and sizes the core enforces on one stored surface; the values are core constants, not wire data. */
export interface SurfaceLimits {
  /** The whole stored `{ messages }` object, as UTF-8 JSON. */
  readonly bytes: number;
  readonly components: number;
  /** The longest root-to-leaf path in the component graph. */
  readonly depth: number;
  readonly dataNodes: number;
}

/** A binding to the surface's data model, resolved by the renderer. */
export interface SurfacePath {
  readonly "@path": string;
}

export type SurfaceValue =
  | string
  | number
  | boolean
  | null
  | readonly SurfaceValue[]
  | { readonly [key: string]: SurfaceValue }
  | SurfacePath;

/** One entry of the flat component list. `component` names a component in the catalog; every other key is its props. */
export interface SurfaceComponent {
  readonly id: string;
  readonly component: string;
  readonly [prop: string]: SurfaceValue | undefined;
}

export interface CreateSurfaceMessage {
  readonly version: "1.0";
  readonly createSurface: { readonly surfaceId: string; readonly catalogId: string };
}

export interface UpdateComponentsMessage {
  readonly version: "1.0";
  readonly updateComponents: { readonly surfaceId: string; readonly components: readonly SurfaceComponent[] };
}

export interface UpdateDataModelMessage {
  readonly version: "1.0";
  readonly updateDataModel: { readonly surfaceId: string; readonly path?: string; readonly value?: SurfaceValue };
}

/** The messages one surface is built from, in the order a renderer applies them. */
export type SurfaceMessage = CreateSurfaceMessage | UpdateComponentsMessage | UpdateDataModelMessage;

/** The A2UI v1.0 message a surface is built from; the name the design gives the wire type. */
export type A2uiMessage = SurfaceMessage;

export interface ReportSurface {
  readonly messages: readonly SurfaceMessage[];
}
