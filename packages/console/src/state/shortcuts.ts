// Keyboard vocabulary shared by dispatch, help and command hints. Local controls own their scopes;
// the page resolves overlays before allowing editor-safe or non-editable global shortcuts.
import type { MessageMode } from "./types.ts";

export type KeyEvent = Partial<Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode" | "defaultPrevented" | "repeat">>;
export const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
export const modKey = (mac = isMac()) => mac ? "⌘" : "Ctrl";
export type Scope = "global" | "outside-editor" | "composer" | "slash-menu" | "tabs" | "sidebar-tabs" | "sidebar-divider" | "pane-gutter" | "picture" | "palette" | "overlay";
type ShortcutBinding = { readonly key?: string; readonly code?: string; readonly ctrl?: boolean; readonly meta?: boolean; readonly alt?: boolean; readonly shift?: boolean };
export interface Shortcut {
  readonly id: string;
  readonly description: string;
  readonly group: string;
  readonly scope: Scope;
  readonly condition: string;
  readonly enabled: (context: ShortcutContext) => boolean;
  readonly risk: "navigation" | "action" | "send" | "stop";
  readonly mac: readonly ShortcutBinding[];
  readonly other: readonly ShortcutBinding[];
  readonly keys: readonly string[];
  readonly repeat: boolean;
}
const key = (key: string, modifiers: Omit<ShortcutBinding, "key"> = {}): ShortcutBinding => ({ key, ...modifiers });
const code = (code: string, modifiers: Omit<ShortcutBinding, "code"> = {}): ShortcutBinding => ({ code, ...modifiers });
function shortcut(id: string, description: string, group: string, scope: Scope, keys: readonly string[], bindings: readonly ShortcutBinding[], options: Partial<Pick<Shortcut, "enabled" | "condition" | "risk" | "repeat" | "mac" | "other">> = {}): Shortcut {
  return { id, description, group, scope, keys, mac: bindings, other: bindings, condition: "While this scope is focused", enabled: () => true, risk: "navigation", repeat: false, ...options };
}
const platform = (binding: ShortcutBinding) => ({ mac: [{ ...binding, meta: true }], other: [{ ...binding, ctrl: true }, { ...binding, meta: true }] });
export const SHORTCUTS: readonly Shortcut[] = [
  shortcut("inbox", "Inbox 열기", "Workspace", "global", [], []),
  shortcut("main", "Main으로 (있는 영역으로)", "Workspace", "global", [], []),
  shortcut("new-workspace", "새 Workspace…", "Workspace", "global", [], []),
  shortcut("pin-tab", "현재 탭 고정", "탭", "global", [], []),
  shortcut("jobs", "작업 목록 열기", "보기", "global", [], []),
  shortcut("send", "기본 방식으로 보내기 (queue 또는 steer)", "메시지 작성", "composer", ["↵"], [key("Enter")], { risk: "send", condition: "Composer can submit" }),
  shortcut("send-other", "기본이 queue면 steer로, steer면 queue로 보내기", "메시지 작성", "composer", ["alt", "↵"], [key("Enter", { alt: true })], { risk: "send", condition: "Composer can submit" }),
  shortcut("newline", "줄바꿈", "메시지 작성", "composer", ["⇧", "↵"], [key("Enter", { shift: true })], { repeat: true }),
  shortcut("slash", "명령 목록 (입력란 맨 앞에서)", "메시지 작성", "composer", ["/"], [key("/")], { condition: "Draft begins with /" }),
  shortcut("stop", "Main 실행 중지 (Main 입력란에서, 실행 중일 때)", "메시지 작성", "composer", ["esc"], [key("Escape")], { risk: "stop", condition: "Main is running and no overlay or slash menu is open" }),
  shortcut("thinking", "사고 수준 순환 (전체를 제외한 대화)", "모델", "composer", ["⇧", "⇥"], [key("Tab", { shift: true })], { risk: "action", condition: "Composer textarea, not the all view", enabled: (context) => context.composer }),
  shortcut("tab-move", "다음 또는 이전 탭으로 이동 (탭 목록에서)", "탭", "tabs", ["←", "→"], [key("ArrowLeft"), key("ArrowRight")], { repeat: true }),
  shortcut("tab-delete", "포커스된 탭 닫기", "탭", "tabs", ["del"], [key("Delete")], { risk: "action", condition: "Focused tab (Mac: forward Delete / fn+delete)" }),
  shortcut("close-tab", "현재 영역의 탭 닫기 (브라우저가 허용할 때)", "탭", "outside-editor", ["Ctrl", "W"], [code("KeyW", { ctrl: true })], { risk: "action", condition: "The focused area shows a tab; outside editable fields", enabled: (context) => context.hasTab }),
  shortcut("move-tab", "탭을 다른 영역으로 이동", "탭", "global", [], []),
  // Main does not move: this focuses the area that holds it, and opens it in the centre when it is open nowhere.
  shortcut("focus-main", "Main으로 (있는 영역으로 포커스)", "보기", "outside-editor", ["alt", "M"], [code("KeyM", { alt: true })], { risk: "action" }),
  shortcut("fold-right", "오른쪽 영역 접기 또는 펴기", "보기", "global", [], []),
  shortcut("palette", "명령 팔레트", "보기", "global", ["mod", "K"], [], platform(code("KeyK"))),
  shortcut("handle-report", "보고 확인 (Inbox의 완료 보고)", "Inbox", "outside-editor", ["E"], [key("e"), key("e", { shift: true })], { risk: "action", condition: "Focused Inbox result or open unhandled result Report", enabled: (context) => context.hasReport === true }),
  shortcut("fold-inbox", "Inbox 목록 접기 또는 펴기", "보기", "outside-editor", ["]"], [key("]")], { risk: "action" }),
  shortcut("settings", "설정", "보기", "global", ["mod", ","], [key(",", { meta: true }), key(",", { ctrl: true })]),
  shortcut("overlay-focus", "대화상자 안에서 포커스 이동", "보기", "overlay", ["⇥", "⇧⇥"], [key("Tab"), key("Tab", { shift: true })], { repeat: true }),
  shortcut("escape", "팝오버 또는 설정 닫기", "보기", "overlay", ["esc"], [key("Escape")]),
  shortcut("sheet", "단축키", "보기", "global", ["mod", "⇧", "/"], [code("Slash", { meta: true, shift: true }), code("Slash", { ctrl: true, shift: true })]),
  shortcut("sidebar-switch", "Inbox/Tickets 전환 (왼쪽 탭에서)", "분할 및 이동", "sidebar-tabs", ["←", "→", "Home", "End"], [key("ArrowLeft"), key("ArrowRight"), key("Home"), key("End")], { repeat: true }),
  shortcut("sidebar-resize", "위아래 분할 크기 (5% / 20%·80%)", "분할 및 이동", "sidebar-divider", ["↑", "↓", "Home", "End"], [key("ArrowUp"), key("ArrowDown"), key("Home"), key("End")], { repeat: true }),
  shortcut("sidebar-reset", "위아래 분할 50% 복원", "분할 및 이동", "sidebar-divider", ["↵"], [key("Enter")]),
  shortcut("pane-resize", "좌우 pane 너비 조절", "분할 및 이동", "pane-gutter", ["←", "→"], [key("ArrowLeft"), key("ArrowRight")], { repeat: true }),
  shortcut("pane-reset", "좌우 pane 기본 너비 복원", "분할 및 이동", "pane-gutter", ["↵", "Space"], [key("Enter"), key(" ")]),
  shortcut("picture-close", "그림 닫기", "그림", "picture", ["esc"], [key("Escape")]),
  shortcut("picture-focus", "그림 안에서 포커스 이동", "그림", "picture", ["⇥", "⇧⇥"], [key("Tab"), key("Tab", { shift: true })], { repeat: true }),
  shortcut("picture-zoom", "그림 확대 / 축소", "그림", "picture", ["+", "=", "-", "_"], [key("+", { shift: true }), key("="), key("-"), key("_", { shift: true })], { repeat: true }),
  shortcut("picture-fit", "그림 맞춤 / 원본 크기", "그림", "picture", ["0", "1"], [key("0"), key("1")]),
  shortcut("picture-pan", "그림 이동", "그림", "picture", ["←", "↑", "↓", "→"], [key("ArrowLeft"), key("ArrowUp"), key("ArrowDown"), key("ArrowRight")], { repeat: true }),
  shortcut("slash-move", "명령 목록 선택 이동", "명령 목록", "slash-menu", ["↑", "↓"], [key("ArrowUp"), key("ArrowDown")], { repeat: true }),
  shortcut("slash-insert", "명령 넣기", "명령 목록", "slash-menu", ["⇥"], [key("Tab")]),
  shortcut("slash-choose", "명령 선택 (인수 없으면 실행)", "명령 목록", "slash-menu", ["↵"], [key("Enter")], { risk: "action" }),
  shortcut("slash-close", "명령 목록 닫기", "명령 목록", "slash-menu", ["esc"], [key("Escape")]),
  shortcut("palette-move", "팔레트 선택 이동", "명령 팔레트", "palette", ["↑", "↓"], [key("ArrowUp"), key("ArrowDown")], { repeat: true }),
  shortcut("palette-choose", "팔레트 명령 실행", "명령 팔레트", "palette", ["↵"], [key("Enter")], { risk: "action" }),
];
export function shortcutById(id: string): Shortcut {
  const found = SHORTCUTS.find((entry) => entry.id === id);
  if (!found) throw new Error(`Unknown shortcut: ${id}`);
  return found;
}
export function ignoredKey(event: KeyEvent): boolean {
  return !!(event.defaultPrevented || event.isComposing || event.keyCode === 229);
}
/** Match key identity only; callers enforce modifiers, composition and scope through matchesShortcut. */
export function matchesKey(event: KeyEvent, key: string): boolean {
  if (/^[a-z]$/i.test(key)) return event.code === `Key${key.toUpperCase()}` || event.key?.toLowerCase() === key.toLowerCase();
  if (/^[0-9]$/.test(key)) return event.code === `Digit${key}` || event.key === key;
  return event.key === key;
}
export function matchesShortcut(id: string, event: KeyEvent, mac = isMac()): boolean {
  const entry = shortcutById(id);
  if (ignoredKey(event) || (event.repeat && !entry.repeat)) return false;
  return (mac ? entry.mac : entry.other).some((binding) => {
    if (!!event.metaKey !== !!binding.meta || !!event.ctrlKey !== !!binding.ctrl || !!event.altKey !== !!binding.alt || !!event.shiftKey !== !!binding.shift) return false;
    if (!binding.code) return binding.key !== undefined && matchesKey(event, binding.key);
    if (event.code === binding.code) return true;
    if (binding.code.startsWith("Key")) return matchesKey(event, binding.code.slice(3));
    return !event.code && binding.code === "Slash" && (event.key === "/" || event.key === "?");
  });
}
export function shortcutKeys(id: string, mac = isMac()): readonly string[] {
  return shortcutById(id).keys.map((key) => key === "mod" ? modKey(mac) : key === "alt" ? mac ? "⌥" : "Alt" : key);
}
export type Overlay = "picture" | "usage" | "settings" | "workspace" | "palette" | "sheet" | "picker" | "drawer";
export interface ShortcutContext {
  readonly overlay?: Overlay;
  readonly editable: boolean;
  readonly composer: boolean;
  readonly dedicated?: boolean;
  readonly hasTab: boolean;
  readonly hasReport?: boolean;
}
/** Pure routing lets tests prove the same precedence the page uses. Local handlers run first in bubbling. */
export function pageShortcut(event: KeyEvent, context: ShortcutContext, mac = isMac()): string | undefined {
  if (ignoredKey(event)) return undefined;
  if (context.overlay) {
    if (context.overlay === "picture") return undefined;
    if (context.overlay === "sheet" && matchesShortcut("sheet", event, mac)) return "sheet";
    if (matchesShortcut("escape", event, mac)) return "escape";
    // A picker is not an exclusive dialog: it keeps the palette/settings/help entry points, but never a background action.
    if (context.overlay === "picker") {
      return SHORTCUTS.find((entry) => entry.scope === "global" && entry.enabled(context) && matchesShortcut(entry.id, event, mac))?.id;
    }
    // The phone's navigation drawer is a view of the workspace, not a dialog over it: what a person does to what it
    // lists (`E` on a row, `]` on the list) works inside it, while a field or editor in the drawer keeps its own keys.
    if (context.overlay === "drawer") {
      return SHORTCUTS.find(
        (entry) => (entry.scope === "global" || (entry.scope === "outside-editor" && !context.editable)) && entry.enabled(context) && matchesShortcut(entry.id, event, mac),
      )?.id;
    }
    return undefined;
  }
  if (context.dedicated) return undefined;
  if (context.composer && matchesShortcut("thinking", event, mac)) return "thinking";
  return SHORTCUTS.find((entry) => (entry.scope === "global" || (entry.scope === "outside-editor" && !context.editable)) && entry.enabled(context) && matchesShortcut(entry.id, event, mac))?.id;
}
export const editableSelector = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";
type ShortcutItem = { readonly label: string; readonly keys: readonly string[] };
type ShortcutGroup = { readonly group: string; readonly items: readonly ShortcutItem[] };

/** The composer's two send shortcuts, also shown in searchable help. */
export function sendLabels(mode: MessageMode) {
  return { send: mode, "send-other": mode === "queue" ? "steer" : "queue" } as const;
}

/** Help and search are projections of the dispatch registry, never a second list. */
export function filterShortcuts(query: string, mode?: MessageMode): readonly ShortcutGroup[] {
  const labels = mode && sendLabels(mode);
  const source: { group: string; items: ShortcutItem[] }[] = [];
  for (const entry of SHORTCUTS) {
    if (!entry.keys.length) continue;
    let group = source.find((group) => group.group === entry.group);
    if (!group) {
      group = { group: entry.group, items: [] };
      source.push(group);
    }
    const label = labels && (entry.id === "send" || entry.id === "send-other") ? `${labels[entry.id]}로 보내기` : entry.description;
    group.items.push({ label, keys: entry.keys });
  }
  const q = query.trim().toLowerCase();
  if (!q) return source;
  return source.map(({ group, items }) => ({ group, items: group.toLowerCase().includes(q) ? items : items.filter((item) => item.label.toLowerCase().includes(q)) })).filter(({ items }) => items.length > 0);
}

