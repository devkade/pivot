// A downward pull on a grip dismisses the surface it holds: past a share of the surface's height, or a flick faster
// than a phone's scroll. The surface follows the finger while it moves and settles back when the pull is too small.

import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

/** A pull of 30% of the surface's height dismisses it, however slowly it went. */
const DISMISS_SHARE = 0.3;
/** A flick this fast (px per ms), once it has gone at least `FLICK_PX`, dismisses it too. */
const DISMISS_SPEED = 0.5;
const FLICK_PX = 8;
/** How long the surface takes to settle back where it was. */
const SETTLE_MS = 160;

/**
 * Whether a pull of `distance` px, taking `elapsed` ms, dismisses a surface `height` px tall. A pull upward is no
 * dismissal, a strengthened tap of a few px is no flick, and a stroke the browser timed at nothing measured no speed.
 */
export function dismissByPull(distance: number, height: number, elapsed: number): boolean {
  const pulled = Math.max(0, distance);
  if (height > 0 && pulled > height * DISMISS_SHARE) return true;
  return pulled >= FLICK_PX && elapsed > 0 && pulled / elapsed > DISMISS_SPEED;
}

/** What the grip's own element listens for; spread onto it. */
export interface GripHandlers {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: () => void;
  readonly onLostPointerCapture: () => void;
}

/**
 * The pull a grip gives `surface`: the surface follows the pointer down and returns to rest, and a pull far enough
 * dismisses it. The grip owns the stroke (it takes the pointer and sets `touch-action` through its own class), so the
 * page behind the surface never scrolls instead; one pointer at a time, and a stroke the browser takes away puts the
 * surface back where it was rather than leaving it halfway down.
 *
 * The styles written here are taken away again: nothing of this gesture outlives it on the element. Reduced motion is the
 * stylesheet's own rule (`index.css`), which no inline transition survives.
 */
export function usePullToDismiss(surface: RefObject<HTMLElement | null>, onDismiss: () => void): GripHandlers {
  const pull = useRef<{ readonly id: number; readonly y: number; readonly at: number } | undefined>(undefined);
  /** The surface back where it was, with no transition: a stroke that ended nowhere leaves nothing behind. */
  const rest = () => {
    const node = surface.current;
    if (node === null) return;
    node.style.transition = "none";
    node.style.transform = "";
    // The transition has done its work on the next frame; from then on the element carries no inline style of ours.
    requestAnimationFrame(() => {
      node.style.transition = "";
    });
  };
  /** A pull too small to dismiss: the surface springs back from where the finger left it. */
  const settle = () => {
    const node = surface.current;
    if (node === null) return;
    // A tap that never moved has nothing to spring back from, so it leaves no transition behind to wait on.
    if (node.style.transform === "" || node.style.transform === "none") {
      rest();
      return;
    }
    node.style.transition = `transform ${SETTLE_MS}ms ease-out`;
    node.style.transform = "";
    node.addEventListener(
      "transitionend",
      () => {
        node.style.transition = "";
      },
      { once: true },
    );
  };
  const end = (event: ReactPointerEvent<HTMLElement>) => {
    const begun = pull.current;
    const node = surface.current;
    // A second pointer lifting over the grip is not the stroke that started: the one still down keeps its pull.
    if (begun !== undefined && event.pointerId !== begun.id) return;
    pull.current = undefined;
    if (begun === undefined || node === null) return;
    if (dismissByPull(event.clientY - begun.y, node.getBoundingClientRect().height, event.timeStamp - begun.at)) {
      rest();
      onDismiss();
      return;
    }
    settle();
  };
  return {
    onPointerDown(event) {
      const node = surface.current;
      // One stroke at a time, and only the primary button of a mouse starts one.
      if (node === null || pull.current !== undefined || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pull.current = { id: event.pointerId, y: event.clientY, at: event.timeStamp };
      node.style.transition = "none";
    },
    onPointerMove(event) {
      const begun = pull.current;
      const node = surface.current;
      if (begun === undefined || node === null || event.pointerId !== begun.id) return;
      node.style.transform = `translateY(${Math.max(0, event.clientY - begun.y)}px)`;
    },
    onPointerUp: end,
    onPointerCancel() {
      pull.current = undefined;
      rest();
    },
    // The browser took the stroke away (the surface was hidden, or another element claimed the pointer): as a cancel.
    onLostPointerCapture() {
      if (pull.current === undefined) return;
      pull.current = undefined;
      rest();
    },
  };
}
