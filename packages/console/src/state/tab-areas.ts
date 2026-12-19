import { MAIN, viewKey, viewOfKey } from "./views.ts";
import type { Tab, View } from "./types.ts";

export type AreaId = "center" | "right";
export interface TabArea {
  readonly tabs: readonly Tab[];
  readonly activeKey?: string;
}
export interface TabLayout {
  readonly version: 1;
  readonly areas: Readonly<Record<AreaId, TabArea>>;
  readonly focusedArea: AreaId;
  readonly rightCollapsed: boolean;
  readonly rightWidth?: number;
  /** A session-only choice; removing the last right tab always clears it. */
  readonly emptyRightOpen: boolean;
}
export type AreaAction =
  | { readonly type: "open"; readonly view: View; readonly area?: AreaId }
  | { readonly type: "close"; readonly key: string; readonly explicit?: boolean }
  /** Index in the destination after source removal, clamped inside the tab's pin group. */
  | { readonly type: "move"; readonly key: string; readonly area: AreaId; readonly index: number }
  | { readonly type: "pin"; readonly key: string; readonly pinned: boolean }
  | { readonly type: "collapse-right"; readonly collapsed: boolean }
  | { readonly type: "focus-main" }
  | { readonly type: "focus"; readonly area: AreaId }
  | { readonly type: "cancel" };

export function emptyLayout(): TabLayout {
  return { version: 1, areas: { center: { tabs: [], activeKey: undefined }, right: { tabs: [], activeKey: undefined } }, focusedArea: "center", rightCollapsed: true, rightWidth: undefined, emptyRightOpen: false };
}

export const AREAS: readonly AreaId[] = ["center", "right"];

/** The layout a first visit has: Main in the centre, and an empty right area that stays folded until something opens there. */
export function firstLayout(): TabLayout {
  return { ...emptyLayout(), areas: { center: { tabs: [MAIN], activeKey: "main" }, right: { tabs: [], activeKey: undefined } } };
}

export function ownerOf(layout: TabLayout, key: string): AreaId | undefined {
  return AREAS.find((area) => layout.areas[area].tabs.some((tab) => viewKey(tab) === key));
}

/** The tab an area shows, pin and all; `undefined` when the area has no tab or names one it does not hold. */
export function areaTab(layout: TabLayout, area: AreaId): Tab | undefined {
  const active = layout.areas[area].activeKey;
  return active === undefined ? undefined : layout.areas[area].tabs.find((tab) => viewKey(tab) === active);
}

/** The tab an area shows, as the plain view the URL and the conversation name. */
export function areaView(layout: TabLayout, area: AreaId): View | undefined {
  return viewOfKey(layout.areas[area].activeKey);
}

/**
 * What the page calls its open view: the focused area's shown tab, else the other area's. An empty workspace keeps the
 * last view it showed, so the URL never invents a Main nobody opened.
 */
export function layoutView(layout: TabLayout): View | undefined {
  return areaView(layout, layout.focusedArea) ?? areaView(layout, layout.focusedArea === "center" ? "right" : "center");
}

/** A folded tab is still saved, but its URL must not reopen it on reload. */
export function noVisibleTabs(layout: TabLayout): boolean {
  return layout.areas.center.tabs.length === 0 && (layout.rightCollapsed || layout.areas.right.tabs.length === 0);
}

/** Whether the right area is on screen: it is, while it holds tabs, and while a person opened it empty by hand. */
export function rightShown(layout: TabLayout): boolean {
  return !layout.rightCollapsed || layout.emptyRightOpen;
}

function select(layout: TabLayout, area: AreaId, key: string): TabLayout {
  if (layout.focusedArea === area && layout.areas[area].activeKey === key && (area !== "right" || !layout.rightCollapsed)) return layout;
  return { ...layout, focusedArea: area, areas: { ...layout.areas, [area]: { ...layout.areas[area], activeKey: key } }, ...(area === "right" ? { rightCollapsed: false, emptyRightOpen: false } : {}) };
}

function remove(area: TabArea, key: string): TabArea {
  const index = area.tabs.findIndex((tab) => viewKey(tab) === key);
  const tabs = area.tabs.filter((tab) => viewKey(tab) !== key);
  const activeKey = area.activeKey === key ? (tabs[index] ?? tabs[index - 1]) : undefined;
  return { tabs, activeKey: area.activeKey === key ? (activeKey === undefined ? undefined : viewKey(activeKey)) : area.activeKey };
}

function insert(tabs: readonly Tab[], tab: Tab, index: number): readonly Tab[] {
  const pins = tabs.filter((item) => item.pinned).length;
  const requested = Number.isFinite(index) ? Math.trunc(index) : tabs.length;
  const at = tab.pinned ? Math.max(0, Math.min(pins, requested)) : Math.max(pins, Math.min(tabs.length, requested));
  return [...tabs.slice(0, at), tab, ...tabs.slice(at)];
}

function collapseEmptyRight(layout: TabLayout): TabLayout {
  if (layout.areas.right.tabs.length > 0) return layout;
  return { ...layout, rightCollapsed: true, emptyRightOpen: false, focusedArea: layout.focusedArea === "right" ? "center" : layout.focusedArea };
}

/** Pure commands over two areas. Identity is global; selection, order and pins belong to an area. */
export function areaTransition(layout: TabLayout, action: AreaAction): TabLayout {
  if (action.type === "cancel") return layout;
  if (action.type === "focus-main") return areaTransition(layout, { type: "open", view: MAIN, area: "center" });
  if (action.type === "focus") {
    const active = layout.areas[action.area].activeKey;
    if (active === undefined) return layout.focusedArea === action.area ? layout : { ...layout, focusedArea: action.area };
    return select(layout, action.area, active);
  }
  if (action.type === "collapse-right") {
    return { ...layout, rightCollapsed: action.collapsed, emptyRightOpen: !action.collapsed && layout.areas.right.tabs.length === 0, focusedArea: action.collapsed && layout.focusedArea === "right" ? "center" : layout.focusedArea };
  }
  if (action.type === "open") {
    const key = viewKey(action.view);
    const area = ownerOf(layout, key) ?? action.area ?? layout.focusedArea;
    if (ownerOf(layout, key) !== undefined) return select(layout, area, key);
    const target = layout.areas[area];
    return select({ ...layout, areas: { ...layout.areas, [area]: { ...target, tabs: insert(target.tabs, action.view, target.tabs.length) } } }, area, key);
  }
  const source = ownerOf(layout, action.key);
  if (source === undefined) return layout;
  const from = layout.areas[source];
  const tab = from.tabs.find((item) => viewKey(item) === action.key);
  if (tab === undefined) return layout;
  if (action.type === "close") {
    if (!action.explicit && tab.pinned) return layout;
    const closed = { ...layout, areas: { ...layout.areas, [source]: remove(from, action.key) } };
    return source === "right" ? collapseEmptyRight(closed) : closed;
  }
  if (action.type === "pin") {
    if (Boolean(tab.pinned) === action.pinned) return layout;
    const tabs = from.tabs.map((item) => viewKey(item) === action.key ? { ...item, pinned: action.pinned } : item);
    return { ...layout, areas: { ...layout.areas, [source]: { ...from, tabs: [...tabs.filter((item) => item.pinned), ...tabs.filter((item) => !item.pinned)] } } };
  }
  const remaining = remove(from, action.key);
  const target = source === action.area ? remaining : layout.areas[action.area];
  const tabs = insert(target.tabs, tab, action.index);
  if (source === action.area) {
    if (tabs.every((item, index) => item === from.tabs[index])) return layout;
    return { ...layout, areas: { ...layout.areas, [source]: { ...from, tabs } } };
  }
  const moved = { ...layout, areas: { ...layout.areas, [source]: remaining, [action.area]: { tabs, activeKey: action.key } } };
  return select(source === "right" ? collapseEmptyRight(moved) : moved, action.area, action.key);
}
