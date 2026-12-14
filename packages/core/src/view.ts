// Resolve live semantic views without changing the stored A2UI message format.
import { pinViews, type ContributionLimits } from "@pivot/extension-api";

/** Core reads a single tree against the same catalog snapshot as live renderers. */
export function createViewReader(limits: ContributionLimits) {
  return (value: unknown, catalogs: unknown, fallbackText: string) => pinViews(limits, catalogs).read(value, fallbackText);
}
