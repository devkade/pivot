// Where the page's own focus moves go in each shell: the skip link's content, and the composer an overlay hands focus
// back to when the control that opened it is gone.

import type { State } from "../state/store.ts";

type ShellKind = "desktop" | "phone";

export function contentOf(kind: ShellKind, _state: State): HTMLElement | null {
  return document.querySelector(kind === "phone" ? ".phone-item" : ".body");
}

/** The centre's composer when its open tab has one (a new tab, the job list and a question have none), else Main's. */
export function inputOf(kind: ShellKind, state: State): HTMLElement | null {
  const centre = document.querySelector<HTMLElement>(`${kind === "phone" ? ".phone-item" : ".body"} .composer-input`);
  if (centre !== null || kind === "phone" || state.mainHidden) return centre;
  return document.querySelector(".mainbar .composer-input");
}
