import type { State } from "../state/store.ts";

export type ShellKind = "desktop" | "phone";

export function contentOf(kind: ShellKind, state: State): HTMLElement | null {
  if (kind === "phone") return document.querySelector(state.panelOpen ? "#panel" : ".phone-screens");
  return document.querySelector(state.mainWide && !state.mainHidden ? ".mainbar" : ".body");
}

export function inputOf(kind: ShellKind, state: State): HTMLElement | null {
  if (kind === "phone") return document.querySelector(".phone .composer-input");
  const region = state.view.kind === "main" || state.mainWide ? ".mainbar" : ".body";
  return document.querySelector(`${region} .composer-input`);
}
