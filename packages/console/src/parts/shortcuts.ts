// The shortcuts sheet: one list of the keys the page answers, shown on Cmd+Shift+/ or Ctrl+Shift+/ instead of spelled out
// under the input. The list names only keys the page handles (the app, or the composer's field for Enter and /):
// shortcuts.test.ts fails when a listed key has no handler, so a new key is added here, with its handler pattern
// in that test, in the same change.

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
// The platform's own modifier glyph, so the sheet reads the way the keyboard is labelled.
export const modKey = (mac = isMac()) => (mac ? "\u2318" : "Ctrl");

type ShortcutGroup = { readonly group: string; readonly items: readonly { readonly label: string; readonly keys: readonly string[] }[] };

/** The page's shortcuts, grouped. `mod` stands for the platform modifier (Cmd on a Mac, Ctrl elsewhere), `alt` for Option or Alt. */
const SHORTCUTS: readonly ShortcutGroup[] = [
  {
    group: "메시지 작성",
    items: [
      { label: "보내기", keys: ["\u21b5"] },
      { label: "줄바꿈", keys: ["\u21e7", "\u21b5"] },
      { label: "명령 목록 (입력란 맨 앞에서)", keys: ["/"] },
      { label: "Main 실행 중지 (Main 입력란에서, 실행 중일 때)", keys: ["esc"] },
    ],
  },
  { group: "모델", items: [{ label: "사고 수준 순환 (전체를 제외한 대화)", keys: ["\u21e7", "\u21e5"] }] },
  {
    group: "탭",
    items: [
      { label: "다음 또는 이전 탭으로 이동 (탭 목록에서)", keys: ["\u2190", "\u2192"] },
      { label: "포커스된 탭 닫기", keys: ["del"] },
      { label: "현재 탭 닫기 (브라우저가 허용할 때)", keys: ["Ctrl", "W"] },
    ],
  },
  {
    group: "보기",
    items: [
      { label: "Main 표시 또는 숨기기", keys: ["alt", "M"] },
      { label: "명령 팔레트", keys: ["mod", "K"] },
      { label: "Inbox 목록 접기 또는 펴기", keys: ["]"] },
      { label: "설정", keys: ["mod", ","] },
      { label: "팝오버 또는 설정 닫기", keys: ["esc"] },
      { label: "단축키", keys: ["mod", "\u21e7", "/"] },
    ],
  },
];

/**
 * Cmd+Shift+/ or Ctrl+Shift+/, either on any platform; only the drawn label follows the platform (`modKey`). Shift turns
 * "/" into "?" on a US layout and into other characters elsewhere, so the physical key (`code`) decides, with `key` as
 * the fallback for a browser that leaves `code` empty.
 */
export function isSheetKey(event: Partial<Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "code" | "key">>): boolean {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return false;
  return event.code === "Slash" || (!event.code && (event.key === "/" || event.key === "?"));
}

/** Ctrl (not Cmd) on every platform; browsers that reserve it never deliver this key to the page. */
export function isCloseTabKey(event: Partial<Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing" | "keyCode" | "code" | "key">>): boolean {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing || event.keyCode === 229) return false;
  return event.code === "KeyW" || (!event.code && event.key?.toLowerCase() === "w");
}

/**
 * Whether a keydown in the composer sends: Enter without Shift, and never while an input method is composing. The Enter
 * that commits a Korean, Japanese or Chinese syllable arrives with `isComposing` set, or as `keyCode` 229 in Safari, and
 * sending on it would send the message early or cut its last syllable off (#145).
 */
export function isSendKey(event: Partial<Pick<KeyboardEvent, "isComposing" | "keyCode" | "key" | "shiftKey">>): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  return event.key === "Enter" && !event.shiftKey;
}

/** The groups whose label or group name holds `query` (case-insensitive), each with only its matching items. */
export function filterShortcuts(query: string, groups = SHORTCUTS): readonly ShortcutGroup[] {
  const q = query.trim().toLowerCase();
  if (q === "") return groups;
  return groups
    .map(({ group, items }) => ({ group, items: group.toLowerCase().includes(q) ? items : items.filter((item) => item.label.toLowerCase().includes(q)) }))
    .filter(({ items }) => items.length > 0);
}
