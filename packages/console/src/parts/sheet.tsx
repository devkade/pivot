// The shortcuts sheet: a searchable dialog over whichever shell is mounted. Its open state is the store's
// (`sheetOpen`); closing it gives focus back to where it was, else to `fallbackFocus()`.

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../lib/hooks.ts";
import type { MessageMode } from "../state/types.ts";
import { filterShortcuts, modKey } from "../state/shortcuts.ts";

const keyClass = "min-w-5 rounded-sm border border-soft border-b-2 bg-page px-1 text-center text-ink";

export function ShortcutList({ query, mac, mode }: { query: string; mac?: boolean; mode?: MessageMode | undefined }) {
  const groups = filterShortcuts(query, mode);
  const mod = modKey(mac);
  return groups.length === 0 ? (
    <div className="shortcuts-empty py-4 text-mute">일치하는 단축키가 없습니다.</div>
  ) : (
    groups.map(({ group, items }) => (
      <div className="shortcuts-group" key={group}>
        <div className="shortcuts-heading pt-3 pb-1 text-xs font-semibold text-mute">{group}</div>
        {items.map(({ label, keys }) => (
          <div className="shortcut flex items-center gap-3 py-1" key={label}>
            <span className="shortcut-label">{label}</span>
            <span className="shortcut-keys ml-auto flex flex-none gap-1">
              {keys.map((key) => (
                <kbd className={keyClass} key={key}>{key === "mod" ? mod : key === "alt" ? (mod === "\u2318" ? "\u2325" : "Alt") : key}</kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    ))
  );
}

export function ShortcutsSheet({ fallbackFocus }: { fallbackFocus: () => HTMLElement | null | undefined }) {
  const { actions, state } = useStore("sheet", "input-mode");
  const open = state.sheetOpen;
  const input = useRef<HTMLInputElement>(null);
  const focusBefore = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  const [query, setQuery] = useState<string>();

  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) {
      focusBefore.current = document.activeElement;
      const node = input.current;
      if (node) {
        node.value = "";
        setQuery("");
        node.focus();
      }
    } else {
      const before = focusBefore.current;
      const back = before instanceof HTMLElement && before !== document.body && before.isConnected ? before : fallbackFocus();
      back?.focus();
    }
  }, [open, fallbackFocus]);

  return createPortal(
    <div
      className="shortcuts fixed inset-0 z-50 grid [place-items:start_center] bg-black/40 pt-[12vh]"
      hidden={!open}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) actions.setSheetOpen(false);
      }}
    >
      <div
        className="shortcuts-sheet w-[min(576px,calc(100vw_-_24px))] overflow-hidden rounded-lg border border-soft bg-paper shadow-[0_24px_60px_-12px_rgb(0_0_0/0.4)]"
        role="dialog"
        aria-modal="true"
        aria-label="키보드 단축키"
      >
        <input
          ref={input}
          className="shortcuts-query h-11 w-full border-0 border-b border-hair bg-transparent px-4"
          type="search"
          placeholder="예: 보내기"
          autoComplete="off"
          aria-label="단축키 검색"
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
        <div className="shortcuts-list grid max-h-[60vh] grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-x-5 overflow-y-auto px-4 pt-1 pb-3">
          {query !== undefined && <ShortcutList query={query} mode={state.inputMode} />}
        </div>
        <div className="shortcuts-foot border-t border-hair px-4 py-2 text-xs text-mute">
          <kbd className={keyClass}>esc</kbd>{" 닫기"}
        </div>
      </div>
    </div>,
    document.body,
  );
}
