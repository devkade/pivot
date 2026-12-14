// Server-only declarations keep projection callbacks out of the browser contract.
import { contributionChecks, type ContributionLimits, type Panel, type Slot, type ViewCatalog } from "./browser.ts";
import type { EntryId } from "./entry.ts";

/** Public facts copied for this entry and input kind. The Host owns the allowlist and target references. */
export type PanelSnapshot = Readonly<Record<string, string | number | boolean | null>>;

/** Synchronous read of one snapshot. The Host supplies identity and revision on the result. */
export interface PanelProjection {
  readonly key: string;
  readonly inputKind: string;
  readonly project: (snapshot: PanelSnapshot) => Pick<Panel, "summary" | "view" | "intents">;
}

/** Server declaration only. Compose rejects duplicate keys and slots without a local panel before publication. */
export interface ViewAPI {
  readonly version: "view/1";
  readonly catalogs: readonly ViewCatalog[];
  readonly panels?: readonly PanelProjection[];
  readonly slots?: readonly Slot[];
}

/** Check a single declaration without calling its projections. Host still checks permissions and cross-entry collisions. */
export function isViewAPI(value: unknown, entry: EntryId, limits: ContributionLimits): value is ViewAPI {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(k => !["version", "catalogs", "panels", "slots"].includes(k))) return false;
  const { version, catalogs, panels = [], slots = [] } = value as Partial<ViewAPI>;
  const checks = contributionChecks(limits);
  if (version !== "view/1" || !checks.catalogs(catalogs) || !Array.isArray(panels) || panels.length > limits.components) return false;
  const declarations: Pick<PanelProjection, "key" | "inputKind">[] = [];
  for (const panel of panels) {
    if (!panel || typeof panel !== "object" || Object.keys(panel).some(k => !["key", "inputKind", "project"].includes(k)) ||
        typeof panel.inputKind !== "string" || panel.inputKind.length > limits.id || !/^[a-zA-Z0-9_-]+$/.test(panel.inputKind) ||
        typeof panel.project !== "function") return false;
    declarations.push({ key: panel.key, inputKind: panel.inputKind });
  }
  return checks.slots(slots, entry, declarations.map(p => p.key)) &&
    checks.withinReadLimits({ version, catalogs, panels: declarations, slots });
}
