// Core reads a stored Report or Interview surface through the `@pivot/a2ui` gate: the v1.0 catalogs, the component
// graph, Pivot's caps and the read-time normalization of component ids from before UAX #31. What the gate serves is
// what the page draws. Live views share the same caps, with the Host's request bounds added.
import { checkSurface as checkA2uiSurface, inspectSurface as inspectA2uiSurface, SURFACE_ID } from "@pivot/a2ui";
import { SURFACE_LIMITS, type ContributionLimits, type ReportSurface, type SurfaceCatalogName } from "@pivot/extension-api";
import { createViewReader } from "./view.ts";

/** The caps a stored surface and a live view share; the gate in `@pivot/a2ui` enforces them on the stored surface. */
export { SURFACE_ID, SURFACE_LIMITS };
export type { SurfaceCatalogName } from "@pivot/extension-api";
export type { SurfaceInspection, SurfaceRefusal } from "@pivot/a2ui";

/** Live views share the stored surface caps. The Host supplies its request bounds. */
export function viewReader(bounds: Pick<ContributionLimits, "id" | "text" | "body">) {
  return createViewReader({ ...bounds, ...SURFACE_LIMITS });
}

/**
 * The stored surface, or why it cannot be served: over a cap (`limits`) or not the catalog's shape (`invalid`), in
 * which case the writer drops the optional surface or the reader falls back whole. A component id from before the UAX
 * #31 ids is normalized, and the normalized messages are what the surface returns.
 */
export function inspectSurface(value: unknown, name: SurfaceCatalogName) {
  return inspectA2uiSurface(value, name);
}

/** The stored surface if it still satisfies Pivot's catalog and limits, else `undefined`. */
export function checkSurface(value: unknown, name: SurfaceCatalogName): ReportSurface | undefined {
  return checkA2uiSurface(value, name);
}
