// The desktop frame's two adjustable columns — the left sidebar and Main — as numbers only. The shell, the store and the
// tests read one rule: a stored width is clamped on the way in, a drag stops between the pane's minimum and maximum,
// and a window too narrow for every pane at its saved width gives the body its room back by shrinking the widest pane
// first, so the reading column never disappears.

/** The panes a person can resize by dragging their edge. */
export type ResizablePane = "sidebar" | "main";
type PaneWidths = Readonly<Record<ResizablePane, number>>;
type PaneShown = Readonly<Record<ResizablePane, boolean>>;

/** Every pane, in the order a tie shrinks them. */
const PANES: readonly ResizablePane[] = ["sidebar", "main"];

/** The width each pane takes on a first visit: v29p's 248 px left sidebar and 320 px Main. */
export const PANE_DEFAULT: PaneWidths = Object.freeze({ sidebar: 248, main: 320 });

/** The narrowest a pane may be dragged to. A drag that ends 40 px past it folds the pane instead. */
export const PANE_MIN: PaneWidths = Object.freeze({ sidebar: 180, main: 260 });

/** The widest a pane may be dragged to on a wide window, whatever room the window has. */
export const PANE_MAX: PaneWidths = Object.freeze({ sidebar: 360, main: 620 });

/** Main's sidebar widened (v29p's 넓게): this wide, or 46% of the window when that is less. */
export const MAIN_WIDE = 620;

/** The room the body keeps to read and write in, whatever the panes ask for. */
export const BODY_MIN = 330;

/**
 * Main's width when the person has not dragged it: the body's own, so Main's chat and the document beside it read at one
 * width (the owner's rule, 2026-12-10). `frameWidth` and the left sidebar's width are what the frame has to give; the
 * answer is half of the rest, kept above Main's minimum and never so wide that the body loses {@link BODY_MIN}.
 */
export function bodyWidthMain(frameWidth: number, sidebar: number): number {
  const available = Math.max(PANE_MIN.main, Math.round(frameWidth - sidebar));
  return Math.max(PANE_MIN.main, Math.min(PANE_MAX.main, Math.round(available / 2), available - BODY_MIN));
}

/** `width`, rounded and kept between the pane's minimum and maximum; a value that is not a number becomes the default. */
export function clampWidth(pane: ResizablePane, width: number): number {
  const finite = Number.isFinite(width) ? width : PANE_DEFAULT[pane];
  return Math.round(Math.min(PANE_MAX[pane], Math.max(PANE_MIN[pane], finite)));
}

/**
 * The widths the frame shows: `room` is the frame's width minus {@link BODY_MIN}. Only a shown pane takes room. When the
 * shown panes ask for more than that, the widest above its minimum gives the excess back first, so the body keeps its
 * room and a drag that made one pane very wide is undone before the other reaches its minimum.
 */
export function fitWidths(widths: PaneWidths, shown: PaneShown, room: number): PaneWidths {
  const out: Record<ResizablePane, number> = {
    sidebar: clampWidth("sidebar", widths.sidebar),
    main: clampWidth("main", widths.main),
  };
  const used = (): number => PANES.reduce((sum, pane) => sum + (shown[pane] ? out[pane] : 0), 0);
  let excess = used() - room;
  while (excess > 0) {
    let widest: ResizablePane | undefined;
    for (const pane of PANES) {
      if (!shown[pane] || out[pane] <= PANE_MIN[pane]) continue;
      if (widest === undefined || out[pane] > out[widest]) widest = pane;
    }
    if (widest === undefined) break;
    const take = Math.min(excess, out[widest] - PANE_MIN[widest]);
    out[widest] -= take;
    excess -= take;
  }
  return out;
}

/** The most `pane` may be dragged to here: its own cap, or what `room` (the frame minus {@link BODY_MIN}) leaves after the other shown pane. */
export function maxWidthFor(pane: ResizablePane, widths: PaneWidths, shown: PaneShown, room: number): number {
  let others = 0;
  for (const other of PANES) if (other !== pane && shown[other]) others += widths[other];
  const available = (Number.isFinite(room) ? room : PANE_MAX[pane]) - others;
  return Math.max(PANE_MIN[pane], Math.min(PANE_MAX[pane], Math.round(available)));
}
