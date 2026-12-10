// The boundary between two of the desktop frame's columns. One gesture vocabulary for all three: drag to move it,
// ← → keys to move it 24 px at a time, Enter or a double-click to put it back to its default, and a drag that ends
// 40 px past the pane's minimum folds the pane (the gesture the prototype offered). The shell decides where each
// boundary sits and which pane it belongs to; this part only turns gestures into a width.

import { matchesShortcut } from "../state/shortcuts.ts";
import { type CSSProperties, type KeyboardEvent, type PointerEvent, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { PANE_MIN, type ResizablePane } from "../state/widths.ts";

const STEP = 24;
const FOLD_PAST = 40;
const DRAG_THRESHOLD = 2;

interface PaneGutterProps {
  readonly pane: ResizablePane;
  readonly label: string;
  /** The pane's side of this boundary: "right" when the pane lies left of it. */
  readonly edge: "left" | "right";
  readonly width: number;
  readonly max: number;
  /** Where an edge gutter sits; absent, the gutter is a flex row between two children and straddles their boundary. */
  readonly anchor?: CSSProperties;
  readonly onWidth: (width: number) => void;
  readonly onReset: () => void;
  readonly onFold: () => void;
}

export function PaneGutter({ pane, label, edge, width, max, anchor, onWidth, onReset, onFold }: PaneGutterProps) {
  const drag = useRef<{ readonly x: number; readonly start: number; raw: number }>(undefined);
  const min = PANE_MIN[pane];
  const ceiling = Math.max(min, max);
  // Which way a pointer or an arrow grows the pane: a pane left of its boundary grows to the right.
  const grows = edge === "right" ? 1 : -1;
  const bounded = (value: number): number => Math.round(Math.min(ceiling, Math.max(min, value)));

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const started = drag.current;
    if (started === undefined) return;
    drag.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (Math.abs(event.clientX - started.x) < DRAG_THRESHOLD) return;
    if (started.raw < min - FOLD_PAST) {
      // A preview is not a choice: folding keeps the width the pane had, so unfolding brings it back as it was.
      onWidth(started.start);
      onFold();
    } else onWidth(bounded(started.raw));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (matchesShortcut("pane-reset", event.nativeEvent)) {
      event.preventDefault();
      onReset();
      return;
    }
    if (!matchesShortcut("pane-resize", event.nativeEvent)) return;
    event.preventDefault();
    onWidth(bounded(width + (event.key === "ArrowRight" ? grows : -grows) * STEP));
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: A splitter is a focusable separator with a current value; an <hr> cannot hold the line this draws or take these handlers.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`${label} 너비 · 끌어서 조절, ← → 키, 더블클릭으로 기본값`}
      aria-valuemin={min}
      aria-valuemax={ceiling}
      aria-valuenow={width}
      aria-valuetext={`${width}px`}
      tabIndex={0}
      data-gutter={pane}
      style={anchor}
      className={cx(
        "gutter pane-gutter group z-2 flex cursor-col-resize touch-none items-center justify-center",
        anchor === undefined ? "relative -mx-3 w-6 flex-none" : "absolute inset-y-0 w-6",
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // A drag must not start a text selection, and the boundary keeps focus so the arrow keys work right after.
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, start: width, raw: width };
      }}
      onPointerMove={(event) => {
        const started = drag.current;
        if (started === undefined) return;
        started.raw = started.start + grows * (event.clientX - started.x);
        onWidth(bounded(started.raw));
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={(event) => {
        event.preventDefault();
        onReset();
      }}
      onKeyDown={onKeyDown}
    >
      <span className="pointer-events-none h-full w-px bg-transparent group-hover:bg-brand group-focus-visible:bg-brand" />
    </div>
  );
}
