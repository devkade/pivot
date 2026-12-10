// Shared sidebar chrome and count badge, independent of pane contents.
import { cx } from "../lib/cx.ts";

/** A sidebar's first-row icon button (v29p's .rail-top .ibtn): a pressed one is the view the sidebar shows. */
export const RAIL_BUTTON = "grid size-7 flex-none place-items-center rounded-sm text-mute hover:bg-block hover:text-ink aria-pressed:bg-[var(--selection)] aria-pressed:text-ink phone:size-(--target)";

/** v29p's first row of a sidebar: 36 px (44 on a phone) under one line, so all three columns start level. */
export const RAIL_TOP = "rail-top flex h-9 flex-none items-center gap-px border-b border-hair px-2 phone:h-11 phone:px-1";

/**
 * v29p's count beside a name (`.lview-count`): how many the Inbox waits on, how many Tickets the list holds, and how
 * many of Main's answers nobody has looked at. One shape for all three, so a count reads the same wherever it sits.
 */
export function Count({ value, className, title }: { readonly value: number; readonly className?: string; readonly title?: string }) {
  return (
    <span className={cx("lview-count flex-none font-mono text-xs text-faint", className)} title={title}>
      {value}
    </span>
  );
}

