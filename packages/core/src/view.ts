// Resolve live semantic views without changing the stored A2UI message format.
import { contributionChecks, type ContributionLimits, type SemanticView, type ViewCatalog } from "@pivot/extension-api";

type ViewRead = { readonly view: SemanticView; readonly catalog: ViewCatalog } | { readonly fallbackText: string };

/** Keep the original text outside the untrusted declaration. Both renderers get the same validated vocabulary and tree. */
export function createViewReader(limits: ContributionLimits) {
  const checks = contributionChecks(limits);
  return function readView(value: unknown, catalogs: unknown, fallbackText: string): ViewRead {
    if (checks.catalogs(catalogs) && checks.view(value, catalogs)) {
      const catalog = catalogs.find(c => c.id === value.catalogId);
      if (catalog) return structuredClone({ view: value, catalog });
    }
    return { fallbackText };
  };
}
