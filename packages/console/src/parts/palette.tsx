// The command palette: Cmd/Ctrl+K over whichever shell is mounted. One list of the frame's actions, filtered as the
// person types; Enter runs the highlighted row, Escape closes. Its open state is the store's (`paletteOpen`), and closing
// gives focus back to where it was, else to `fallbackFocus()`.

import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/cx.ts";
import { useStore } from "../lib/hooks.ts";
import { JOBS, MAIN } from "../state/store.ts";
import { modKey } from "./shortcuts.ts";

type PaletteItem = {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly keys?: string;
  readonly run: () => void;
};

export function CommandPalette({ fallbackFocus, shell }: { fallbackFocus: () => HTMLElement | null | undefined; shell: "desktop" | "phone" }) {
  const { actions, state } = useStore("palette", "inbox-shown");
  const open = state.paletteOpen;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const focusBefore = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  // The frame's actions, named as they are on screen. A label reads the state it would change.
  const items: PaletteItem[] = [
    { id: "inbox", group: "Workspace", label: "Inbox 열기", run: () => actions.openInbox() },
    {
      id: "main",
      group: "Workspace",
      label: "Main 열기",
      run: () => {
        actions.open(MAIN);
        actions.setMainWide(true);
      },
    },
    { id: "new-workspace", group: "Workspace", label: "새 Workspace…", run: () => actions.setWorkspaceOpen(true) },
    {
      id: "fold-inbox",
      group: "보기",
      label: state.inboxListShown ? "Inbox 목록 접기" : "Inbox 목록 펴기",
      keys: "]",
      run: () => actions.toggleInboxList(),
    },
    // A phone has no Main sidebar to hide; the palette lists only what the mounted shell can do.
    ...(shell === "desktop"
      ? [{ id: "fold-main", group: "보기", label: state.mainHidden ? "Main 표시" : "Main 숨기기", keys: modKey() === "\u2318" ? "\u2325M" : "AltM", run: () => actions.setMainHidden(!state.mainHidden) }]
      : []),
    { id: "jobs", group: "보기", label: "작업 목록 열기", run: () => actions.open(JOBS) },
    { id: "settings", group: "보기", label: "설정", keys: `${modKey()},`, run: () => actions.setSettingsOpen(true) },
  ];
  const needle = query.trim().toLowerCase();
  const shown = needle === "" ? items : items.filter((item) => `${item.group} ${item.label}`.toLowerCase().includes(needle));
  const current = Math.min(active, Math.max(shown.length - 1, 0));

  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) {
      focusBefore.current = document.activeElement;
      setQuery("");
      setActive(0);
      input.current?.focus();
    } else {
      // An overlay can have taken the opener's place meanwhile: neither an inert nor a hidden target can take focus.
      const visible = (node: HTMLElement) => node.isConnected && node.closest("[inert]") === null && node.checkVisibility();
      const before = focusBefore.current;
      const back = before instanceof HTMLElement && before !== document.body && visible(before) ? before : fallbackFocus();
      if (back && visible(back)) back.focus();
    }
  }, [open, fallbackFocus]);

  // Reopening resets the query and the active row, which may not change the index, so `open` is a dependency too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the palette's open state must reach the list it scrolls.
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current, open]);

  function choose(item: PaletteItem | undefined) {
    if (item === undefined) return;
    actions.setPaletteOpen(false);
    item.run();
  }

  // Tab stays inside the dialog: the background is inert, and the first and last controls wrap.
  function onTab(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = [...(sheet.current?.querySelectorAll<HTMLElement>("input, button:not([disabled]), [href]") ?? [])].filter((node) => node.offsetParent !== null);
    if (nodes.length === 0) return;
    const index = nodes.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : index === nodes.length - 1 || index === -1 ? 0 : index + 1;
    event.preventDefault();
    nodes[next]?.focus();
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (shown.length === 0) return;
      setActive((now) => (now + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(shown[current]);
    }
  }

  return createPortal(
    <div
      className="command-palette fixed inset-0 z-50 grid [place-items:start_center] bg-black/40 pt-[12vh]"
      hidden={!open}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) actions.setPaletteOpen(false);
      }}
    >
      <div
        ref={sheet}
        className="palette-sheet w-[min(576px,calc(100vw_-_24px))] overflow-hidden rounded-lg border border-soft bg-paper shadow-[0_24px_60px_-12px_rgb(0_0_0/0.4)]"
        role="dialog"
        aria-modal="true"
        aria-label="명령 팔레트"
        onKeyDown={onTab}
      >
        <input
          ref={input}
          className="palette-query h-11 w-full border-0 border-b border-hair bg-transparent px-4"
          type="search"
          placeholder="명령 검색"
          autoComplete="off"
          aria-label="명령 검색"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
        <div ref={list} className="palette-list max-h-[60vh] overflow-y-auto px-2 py-2" role="listbox" aria-label="명령">
          {shown.length === 0 ? (
            <div className="palette-empty px-2 py-4 text-mute">일치하는 명령이 없습니다.</div>
          ) : (
            shown.map((item, index) => (
              <div key={item.id}>
                {(index === 0 || shown[index - 1]?.group !== item.group) && <div className="palette-group px-2 pt-2 pb-1 text-xs font-semibold text-mute">{item.group}</div>}
                <button
                  type="button"
                  className={cx("palette-row flex w-full items-center gap-3 rounded-sm px-2 py-1 text-left phone:min-h-(--target)", index === current ? "bg-block text-ink" : "text-mute hover:bg-block hover:text-ink")}
                  role="option"
                  aria-selected={index === current}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => choose(item)}
                >
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.keys !== undefined && <span className="palette-keys flex-none font-mono text-xs text-mute">{item.keys}</span>}
                </button>
              </div>
            ))
          )}
        </div>
        <div className="palette-foot flex gap-3 border-t border-hair px-4 py-2 text-xs text-mute">
          <span>{"\u21b5 실행"}</span>
          <span>{"\u2191\u2193 선택"}</span>
          <span>{"esc 닫기"}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
