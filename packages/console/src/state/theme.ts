// The page's appearance as the browser resolves it: the system's scheme while the person has not chosen one, else the
// chosen one. `data-theme` on <html> is the one place the stylesheet reads, so both schemes live in index.css as values.

import type { Theme } from "./types.ts";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Whether the system now asks for the dark scheme. */
export const systemIsDark = (media = matchMedia(DARK_QUERY)): boolean => media.matches;

/** The scheme the page draws for `theme`. */
export const resolvedTheme = (theme: Theme, dark: boolean): "light" | "dark" => (theme === "system" ? (dark ? "dark" : "light") : theme);

/** Applies `theme` to the document, resolving the system choice now. */
export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = resolvedTheme(theme, systemIsDark());
}

/** The media query the page listens to while the choice is the system's. */
export const darkMediaQuery = (): MediaQueryList => matchMedia(DARK_QUERY);
