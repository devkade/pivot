import { areaTransition, emptyLayout, type AreaId, type TabArea, type TabLayout } from "./tab-areas.ts";
import { formatRoute, parseRoute } from "./route.ts";
import { viewKey } from "./store.ts";
import type { Tab, View } from "./types.ts";
import { clampWidth } from "./widths.ts";

export const TAB_LAYOUT_KEY = "pivot.tab-layout";
export const TAB_LAYOUT_RECOVERY_KEY = "pivot.tab-layout.recovery";
type StoredValues = Readonly<Record<string, string | null | undefined>>;
export interface ParsedTabLayout {
  readonly layout: TabLayout;
  readonly source: "saved" | "legacy" | "default";
  readonly writable: boolean;
  /** Exact damaged values. The caller must preserve these before replacing the layout. */
  readonly recovery: Readonly<Record<string, string>>;
  readonly warnings: readonly string[];
}
interface RestoreLocation {
  readonly hash?: string;
  /** The current history entry marks an explicitly emptied workspace, not a new external link. */
  readonly emptyWorkspace?: boolean;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function layoutRoute(route: string | undefined): View | undefined {
  const view = parseRoute(route);
  return view?.kind === "report" && !Number.isSafeInteger(view.seq) ? undefined : view;
}

function restoreLocation(layout: TabLayout, location: RestoreLocation, saved: boolean): TabLayout {
  const empty = layout.areas.center.tabs.length === 0 && layout.areas.right.tabs.length === 0;
  const view = layoutRoute(location.hash);
  return view === undefined || (saved && empty && location.emptyWorkspace) ? layout : areaTransition(layout, { type: "open", view, area: "center" });
}

function readTabs(value: unknown, seen: Set<string>, damaged: () => void): readonly Tab[] {
  if (!Array.isArray(value)) { damaged(); return []; }
  const tabs: Tab[] = [];
  for (const entry of value) {
    const item = record(entry);
    const route = typeof entry === "string" ? entry : item?.route;
    const view = typeof route === "string" ? layoutRoute(route) : undefined;
    if (view === undefined) { damaged(); continue; }
    const key = viewKey(view);
    if (seen.has(key)) { damaged(); continue; }
    seen.add(key);
    if (item?.pinned !== undefined && typeof item.pinned !== "boolean") damaged();
    tabs.push(item?.pinned === true ? { ...view, pinned: true } : view);
  }
  const sorted = [...tabs.filter((tab) => tab.pinned), ...tabs.filter((tab) => !tab.pinned)];
  if (sorted.some((tab, index) => tab !== tabs[index])) damaged();
  return sorted;
}

function activeArea(tabs: readonly Tab[], active: unknown, damaged: () => void): TabArea {
  if (typeof active === "string" && tabs.some((tab) => viewKey(tab) === active)) return { tabs, activeKey: active };
  if (active !== undefined || tabs.length > 0) damaged();
  return { tabs, activeKey: tabs[0] === undefined ? undefined : viewKey(tabs[0]) };
}

/** Parses snapshots only. No storage or runtime state is changed until an explicit save succeeds. */
export function parseTabLayout(stored: StoredValues, location: RestoreLocation = {}): ParsedTabLayout {
  const recovery: Record<string, string> = {};
  const warnings: string[] = [];
  const damaged = (key: string): void => {
    const raw = stored[key];
    if (typeof raw !== "string" || key in recovery) return;
    recovery[key] = raw;
    warnings.push(`Recovered invalid ${key}; original value must be backed up before saving.`);
  };
  const width = (value: unknown, key: string): number | undefined => {
    if (value === undefined || value === null) return undefined;
    if ((typeof value !== "number" && typeof value !== "string") || value === "" || !Number.isFinite(Number(value))) { damaged(key); return undefined; }
    const clamped = clampWidth("main", Number(value));
    if (clamped !== Math.round(Number(value)) || (key === TAB_LAYOUT_KEY && typeof value !== "number")) damaged(key);
    return clamped;
  };
  let layout: TabLayout | undefined;
  let source: ParsedTabLayout["source"] = "default";
  const raw = stored[TAB_LAYOUT_KEY];
  if (raw !== undefined && raw !== null) {
    let saved: Record<string, unknown> | undefined;
    try { saved = record(JSON.parse(raw)); } catch { damaged(TAB_LAYOUT_KEY); }
    if (typeof saved?.version === "number" && saved.version > 1) {
      return { layout: restoreLocation(areaTransition(emptyLayout(), { type: "focus-main" }), location, false), source: "default", writable: false, recovery: {}, warnings: ["A newer tab layout version is stored; it will not be overwritten."] };
    }
    const areas = record(saved?.areas);
    const center = record(areas?.center);
    const right = record(areas?.right);
    if (saved?.version === 1 && center !== undefined && right !== undefined && Array.isArray(center.tabs) && Array.isArray(right.tabs) && (saved.focusedArea === "center" || saved.focusedArea === "right") && typeof saved.rightCollapsed === "boolean") {
      const bad = (): void => damaged(TAB_LAYOUT_KEY);
      const seen = new Set<string>();
      const centerTabs = readTabs(center.tabs, seen, bad);
      const rightTabs = readTabs(right.tabs, seen, bad);
      layout = {
        version: 1,
        areas: { center: activeArea(centerTabs, center.activeKey, bad), right: activeArea(rightTabs, right.activeKey, bad) },
        focusedArea: saved.focusedArea,
        rightCollapsed: rightTabs.length === 0 || saved.rightCollapsed,
        rightWidth: width(saved.rightWidth, TAB_LAYOUT_KEY),
        emptyRightOpen: false,
      };
      if (layout.rightCollapsed && layout.focusedArea === "right") {
        bad();
        layout = { ...layout, focusedArea: "center" };
      }
      source = "saved";
    } else damaged(TAB_LAYOUT_KEY);
  }
  if (layout === undefined) {
    const seen = new Set<string>();
    let tabs: readonly Tab[] = [];
    const rawTabs = stored["pivot.tabs"];
    if (rawTabs !== undefined && rawTabs !== null) {
      try { tabs = readTabs(JSON.parse(rawTabs), seen, () => damaged("pivot.tabs")); } catch { damaged("pivot.tabs"); }
    }
    if (!seen.has("main")) tabs = [...tabs, { kind: "main" }];
    const jobs = stored["pivot.right.view"] === "jobs" && !seen.has("jobs");
    if (stored["pivot.right.view"] != null && stored["pivot.right.view"] !== "main" && stored["pivot.right.view"] !== "jobs") damaged("pivot.right.view");
    if (stored["pivot.main.hidden"] != null && stored["pivot.main.hidden"] !== "0" && stored["pivot.main.hidden"] !== "1") damaged("pivot.main.hidden");
    layout = {
      ...emptyLayout(),
      areas: { center: { tabs, activeKey: "main" }, right: jobs ? { tabs: [{ kind: "jobs" }], activeKey: "jobs" } : { tabs: [] } },
      rightCollapsed: !jobs || stored["pivot.main.hidden"] === "1",
      rightWidth: width(stored["pivot.main.width"], "pivot.main.width"),
    };
    source = ["pivot.tabs", "pivot.right.view", "pivot.main.hidden", "pivot.main.width"].some((key) => stored[key] != null) ? "legacy" : "default";
  }
  return { layout: restoreLocation(layout, location, source === "saved"), source, writable: true, recovery, warnings };
}

/** Route records stay compatible with legacy pin encoding; session-only empty opening is excluded. */
export function serializeTabLayout(layout: TabLayout): string {
  const area = (id: AreaId) => ({ tabs: layout.areas[id].tabs.map((tab) => tab.pinned ? { route: formatRoute(tab), pinned: true } : formatRoute(tab)), activeKey: layout.areas[id].activeKey });
  const rightCollapsed = layout.areas.right.tabs.length === 0 || layout.rightCollapsed;
  return JSON.stringify({ version: 1, areas: { center: area("center"), right: area("right") }, focusedArea: rightCollapsed && layout.focusedArea === "right" ? "center" : layout.focusedArea, rightCollapsed, rightWidth: layout.rightWidth });
}

/** Opt-in persistence for the future activation. Never delete or dual-write legacy keys. */
export function saveTabLayout(storage: Pick<Storage, "setItem">, parsed: ParsedTabLayout): { readonly saved: boolean; readonly warning?: string } {
  if (!parsed.writable) return { saved: false, warning: parsed.warnings[0] };
  try {
    if (Object.keys(parsed.recovery).length > 0) storage.setItem(TAB_LAYOUT_RECOVERY_KEY, JSON.stringify(parsed.recovery));
    storage.setItem(TAB_LAYOUT_KEY, serializeTabLayout(parsed.layout));
    return { saved: true };
  } catch {
    return { saved: false, warning: "Tab layout was recovered for this session but could not be saved." };
  }
}
