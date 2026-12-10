// Where the page's own focus moves go in each shell: the skip link's content, and the composer an overlay hands focus
// back to when the control that opened it is gone.

import type { State } from "../state/store.ts";

type ShellKind = "desktop" | "phone";

export function contentOf(kind: ShellKind, _state: State): HTMLElement | null {
  return document.querySelector(kind === "phone" ? ".phone-item" : ".body");
}

/** The active phone drawer's control, else the centre's composer or the desktop Main fallback. */
export function inputOf(kind: ShellKind, state: State): HTMLElement | null {
  if (kind === "phone" && state.drawer !== undefined) {
    const drawer = document.getElementById(`phone-${state.drawer}`);
    return drawer?.querySelector<HTMLElement>(".title-search, .composer-input") ?? drawer?.querySelector<HTMLElement>("button") ?? null;
  }
  const centre = document.querySelector<HTMLElement>(`${kind === "phone" ? ".phone-item" : ".body"} .composer-input`);
  if (centre !== null || kind === "phone" || state.mainHidden) return centre;
  return document.querySelector(".mainbar .composer-input");
}
