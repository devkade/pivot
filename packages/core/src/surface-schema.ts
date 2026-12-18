// The core's entry to the `@pivot/a2ui` gate a stored Report or Interview surface is read through: the v1.0 catalogs,
// the component graph, Pivot's caps and the read-time normalizing of component ids written before UAX #31. What the
// gate serves is what the page draws. Live views share the same caps, with the Host's request bounds added.
import { SURFACE_LIMITS, type ContributionLimits } from "@pivot/extension-api";
import { createViewReader } from "./view.ts";

/** The caps a stored surface and a live view share; the gate in `@pivot/a2ui` enforces them on the stored surface. */
export { SURFACE_LIMITS };
export type { SurfaceCatalogName } from "@pivot/extension-api";
// The gate itself: `inspectSurface` for the write boundary (limits or invalid) and `checkSurface` for a read.
export { checkSurface, inspectSurface, SURFACE_ID, type SurfaceInspection, type SurfaceRefusal } from "@pivot/a2ui";

/** Live views share the stored surface caps. The Host supplies its request bounds. */
export function viewReader(bounds: Pick<ContributionLimits, "id" | "text" | "body">) {
  return createViewReader({ ...bounds, ...SURFACE_LIMITS });
}
