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

/** The caps one stored surface and live view share across Core, Host and Console. */
export const SURFACE_LIMITS: SurfaceLimits = {
  bytes: 64 * 1024,
  components: 128,
  depth: 8,
  dataNodes: 2_000,
};

/** The two catalogs whose component contract Core validates and the page draws. */
export type SurfaceCatalogName = "report" | "interview";

/** One catalog's contract: its wire id, its root component, and the props each component declares. */
export type SurfaceCatalogContract = {
  readonly id: SurfaceCatalogId;
  readonly root: string;
  readonly props: Readonly<Record<string, readonly string[]>>;
};

const REPORT_CATALOG_CONTRACT: SurfaceCatalogContract = {
  id: SURFACE_CATALOGS.report,
  root: "Report",
  props: {
    Report: ["children"],
    Lead: ["text"],
    // A body's prose block: Markdown, drawn in the author's order rather than under a fixed section title.
    Prose: ["text"],
    // One section of a body: a short title, its summary and the children that draw its visuals and folded proof.
    Section: ["title", "summary", "children"],
    // A section's optional folded raw evidence; the children draw the proof block inside the fold.
    Proof: ["children"],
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

const INTERVIEW_CATALOG_CONTRACT: SurfaceCatalogContract = {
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

/** The one catalog contract Core validates and the page draws; a registry only names the draw for each component. */
export const SURFACE_CATALOG_CONTRACTS: Readonly<Record<SurfaceCatalogName, SurfaceCatalogContract>> = {
  report: REPORT_CATALOG_CONTRACT,
  interview: INTERVIEW_CATALOG_CONTRACT,
};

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
