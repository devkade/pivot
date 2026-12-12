// The shortcuts sheet: a searchable dialog over whichever shell is mounted, a bottom sheet on a phone, where a pull at
// its grip closes it. Its open state is the store's (`sheetOpen`); closing it gives focus back to where it was, else to
// `fallbackFocus()`.

import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/cx.ts";
import { usePullToDismiss } from "../lib/dismiss.ts";
import { useStore } from "../lib/hooks.ts";
import { filterShortcuts, modKey } from "../state/shortcuts.ts";
import { Grip } from "./grip.tsx";

const keyClass = "min-w-5 rounded-sm border border-soft border-b-2 bg-page px-1 text-center text-ink";

export function ShortcutList({ query, mac }: { query: string; mac?: boolean }) {
  const groups = filterShortcuts(query);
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

export function ShortcutsSheet({ shell, fallbackFocus }: { readonly shell: "phone" | "desktop"; readonly fallbackFocus: () => HTMLElement | null | undefined }) {
  const { actions, state } = useStore("sheet");
  const open = state.sheetOpen;
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusBefore = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  const [query, setQuery] = useState<string>();
  const phone = shell === "phone";
  const pull = usePullToDismiss(panel, () => actions.setSheetOpen(false));

  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) {
      focusBefore.current = document.activeElement;
      const node = input.current;
      if (node) {
        node.value = "";
        setQuery("");
        // A phone's keyboard would come up over the sheet and the grip with it, so focus stays on the sheet itself; a
        // desktop opens straight into the search field.
        if (phone) panel.current?.focus();
        else node.focus();
      }
    } else {
      const before = focusBefore.current;
      const back = before instanceof HTMLElement && before !== document.body && before.isConnected ? before : fallbackFocus();
      back?.focus();
    }
  }, [open, fallbackFocus, phone]);

  return createPortal(
    <div
      className={cx("shortcuts fixed inset-0 z-50 grid bg-black/40", phone ? "items-end" : "[place-items:start_center] pt-[12vh]")}
      hidden={!open}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) actions.setSheetOpen(false);
      }}
    >
      <div
        ref={panel}
        className={cx(
          "shortcuts-sheet overflow-hidden border border-soft bg-paper shadow-[0_24px_60px_-12px_rgb(0_0_0/0.4)] outline-none",
          phone ? "w-full rounded-t-xl pb-[env(safe-area-inset-bottom)]" : "w-[min(576px,calc(100vw_-_24px))] rounded-lg",
        )}
        role="dialog"
        aria-modal="true"
        aria-label="키보드 단축키"
        tabIndex={-1}
      >
        {phone ? <Grip {...pull} /> : null}
        <input
          ref={input}
          className="shortcuts-query h-11 w-full border-0 border-b border-hair bg-transparent px-4"
          type="search"
          placeholder="예: 보내기"
          autoComplete="off"
          aria-label="단축키 검색"
          onInput={(event) => setQuery(event.currentTarget.value)}
        />
        <div className={cx("shortcuts-list grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-x-5 overflow-y-auto px-4 pt-1 pb-3", phone ? "max-h-[50vh]" : "max-h-[60vh]")}>
          {query !== undefined && <ShortcutList query={query} />}
        </div>
        <div className="shortcuts-foot border-t border-hair px-4 py-2 text-xs text-mute">
          <kbd className={keyClass}>esc</kbd>{" 닫기"}
        </div>
      </div>
    </div>,
    document.body,
  );
}
