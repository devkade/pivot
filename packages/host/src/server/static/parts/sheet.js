// The shortcuts sheet: a searchable dialog over whichever shell is mounted. Its open state is the store's
// (`sheetOpen`); closing it gives focus back to where it was, else to `fallbackFocus()`.

import { renderShortcuts } from "./shortcuts.js";
import { el } from "./transcript.js";

export function mountShortcutsSheet(box, { store, actions }, { fallbackFocus }) {
  const overlay = el("div", "shortcuts");
  overlay.hidden = true;
  const sheet = el("div", "shortcuts-sheet");
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", "키보드 단축키");
  const query = el("input", "shortcuts-query");
  query.type = "search";
  query.placeholder = "예: 보내기";
  query.autocomplete = "off";
  query.setAttribute("aria-label", "단축키 검색");
  const list = el("div", "shortcuts-list");
  const foot = el("div", "shortcuts-foot");
  foot.append(el("kbd", undefined, "esc"), " 닫기");
  sheet.append(query, list, foot);
  overlay.append(sheet);
  box.append(overlay);

  let focusBefore;
  function render() {
    const open = store.state.sheetOpen;
    if (open === !overlay.hidden) return;
    overlay.hidden = !open;
    if (open) {
      focusBefore = document.activeElement;
      query.value = "";
      renderShortcuts(list, "");
      query.focus();
    } else {
      const back = focusBefore instanceof HTMLElement && focusBefore !== document.body && focusBefore.isConnected ? focusBefore : fallbackFocus();
      back?.focus();
    }
  }

  query.addEventListener("input", () => renderShortcuts(list, query.value));
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) actions.setSheetOpen(false);
  });
  const off = store.on("sheet", render);
  return {
    destroy() {
      off();
      overlay.remove();
    },
  };
}
