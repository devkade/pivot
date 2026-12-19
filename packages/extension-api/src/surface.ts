// The A2UI catalog ids Pivot reserves and the caps one stored surface and a live view share. A catalog id is an opaque
// identifier: the renderer never fetches it, `example.org` is a placeholder, not a request, and extensions may not claim
// one for a catalog of their own.
//
// The catalogs themselves, the v1.0 wire types a stored surface is written with and the gate that checks one live in
// `@pivot/a2ui` (core validates with them and the Console draws with them). This package carries only what an extension
// needs to name: the reserved ids and the caps.

/** Console drafts and numbered chat replies share the same human-readable answer. */
export function answerTextOf(label: string | undefined, comment = ""): string {
  const text = comment.trim();
  if (label === undefined) return text;
  return text ? `선택: ${label} / 추가 의견: ${text}` : `선택: ${label}`;
}

/** Keep answers in the same order as the question ids passed to the recipient. */
export function answerBatchText(texts: readonly string[]): string {
  return texts.length === 1 ? texts.join("") : texts.map(text => `- ${text}`).join("\n");
}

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

/** The two catalogs whose surfaces Core validates and the page draws. */
export type SurfaceCatalogName = "report" | "interview";
