// A diagram in the card, fitted to the card's width, and the same drawing large in a viewer over the page: the SVG is
// copied once, moved and scaled by one transform, zoomed by wheel, pinch or the buttons, panned by dragging, and closed
// by Escape or the close button (#392). Mermaid's diagrams and the page's own share this.
import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useConsole } from "../lib/console.tsx";
import { Icon } from "./icons.tsx";

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const KEY_PAN = 48;
// Fit leaves the drawing off every edge: 48 px on a wide screen, half that where the stage itself is a phone.
const FIT_PAD = 48;
const FIT_PAD_PHONE = 24;

/** The copied SVG and the size it was drawn at, so the viewer can fit it and show it at 100%. */
interface Art {
  readonly svg: SVGSVGElement;
  readonly width: number;
  readonly height: number;
}

/** One placement of the copy: its scale and its top-left corner in the stage. */
interface View {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** A diagram fitted to its card that opens large on a click, Enter or Space. */
export function DiagramZoom({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const card = useRef<HTMLButtonElement>(null);
  const [art, setArt] = useState<Art>();

  function open(): void {
    const svg = card.current?.querySelector("svg");
    if (svg === null || svg === undefined) return;
    const box = svg.viewBox.baseVal;
    const drawn = svg.getBoundingClientRect();
    const width = box.width > 0 ? box.width : drawn.width;
    const height = box.height > 0 ? box.height : drawn.height;
    if (width <= 0 || height <= 0) return;
    const copy = svg.cloneNode(true) as SVGSVGElement;
    isolate(copy);
    // The copy is placed by its natural size and the viewer's transform; the card's width rule must not scale it too.
    copy.setAttribute("width", String(width));
    copy.setAttribute("height", String(height));
    copy.style.width = `${width}px`;
    copy.style.height = `${height}px`;
    copy.style.maxWidth = "none";
    copy.style.minWidth = "0";
    setArt({ svg: copy, width, height });
  }

  return (
    <>
      <button ref={card} type="button" className="diagramwrap" aria-label={`${label} 크게 보기`} title="크게 보기" onClick={open}>
        {children}
        <span className="diagram-open">
          <Icon name="expand" size={14} />
        </span>
      </button>
      {art === undefined ? null : <DiagramViewer art={art} label={label} returnTo={card} onClose={() => setArt(undefined)} />}
    </>
  );
}

function DiagramViewer({ art, label, returnTo, onClose }: {
  readonly art: Art;
  readonly label: string;
  readonly returnTo: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const { actions } = useConsole();
  const dialog = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const viewRef = useRef(view);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ clientX: number; clientY: number; view: View } | undefined>(undefined);
  const pinch = useRef<{ distance: number; mid: { x: number; y: number } } | undefined>(undefined);

  // The placement that shows the whole drawing, never larger than its own size.
  const fit = useCallback((): View => {
    const rect = stage.current?.getBoundingClientRect();
    const width = rect?.width ?? 0;
    const height = rect?.height ?? 0;
    if (width <= 0 || height <= 0) return { scale: 1, x: 0, y: 0 };
    const pad = width < 720 ? FIT_PAD_PHONE : FIT_PAD;
    return centered(art, Math.min((width - pad * 2) / art.width, (height - pad * 2) / art.height, 1), width, height);
  }, [art]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    const change = (): void => setFullscreen(document.fullscreenElement === dialog.current);
    setCanFullscreen(document.fullscreenEnabled);
    document.addEventListener("fullscreenchange", change);
    change();
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  useEffect(() => {
    const node = dialog.current;
    return () => {
      if (node !== null && document.fullscreenElement === node) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  useLayoutEffect(() => {
    host.current?.replaceChildren(art.svg);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const place = (): void => setView(fit());
    place();
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      document.body.style.overflow = overflow;
      art.svg.remove();
    };
  }, [art, fit]);

  // React's wheel listener is passive, so the page would zoom instead of the drawing: this one can refuse that.
  useEffect(() => {
    const node = stage.current;
    if (node === null) return;
    const element = node;
    function onWheel(event: WheelEvent): void {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      // A trackpad pinch arrives as ctrl+wheel with small deltas; a notch is 100, and a line is about 16.
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const factor = Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002));
      setView((current) => zoomed(current, factor, cx, cy));
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  // The viewer is a modal in the app's own guard (#392): the page behind it is inert and its shortcuts hear nothing
  // while this is open. Focus goes back only after that change has rendered, or an inert opener cannot take it.
  useLayoutEffect(() => {
    actions.setDiagramOpen(true);
    close.current?.focus();
    const back = returnTo.current;
    return () => {
      actions.setDiagramOpen(false);
      requestAnimationFrame(() => {
        if (back?.isConnected) back.focus();
      });
    };
  }, [actions, returnTo]);

  // On the document, not the dialog: a click on the stage leaves focus on the page body, and Escape must still close.
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  function zoomCenter(factor: number): void {
    const rect = stage.current?.getBoundingClientRect();
    setView((current) => zoomed(current, factor, (rect?.width ?? 0) / 2, (rect?.height ?? 0) / 2));
  }

  function showActual(): void {
    const rect = stage.current?.getBoundingClientRect();
    setView(centered(art, 1, rect?.width ?? art.width, rect?.height ?? art.height));
  }

  function toggleFullscreen(): void {
    const node = dialog.current;
    if (node === null) return;
    if (document.fullscreenElement === node) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    void node.requestFullscreen().catch(() => undefined);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // A press on the stage would otherwise leave focus on the page body, where Tab escapes the viewer.
    dialog.current?.focus({ preventScroll: true });
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 1) {
      drag.current = { clientX: event.clientX, clientY: event.clientY, view: viewRef.current };
      pinch.current = undefined;
      return;
    }
    if (pointers.current.size === 2) {
      drag.current = undefined;
      pinch.current = pairOf([...pointers.current.values()]);
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const point = pointers.current.get(event.pointerId);
    if (point === undefined) return;
    point.x = event.clientX;
    point.y = event.clientY;
    if (pointers.current.size === 1) {
      const start = drag.current;
      if (start === undefined) return;
      setView({ scale: start.view.scale, x: start.view.x + event.clientX - start.clientX, y: start.view.y + event.clientY - start.clientY });
      return;
    }
    const pair = pairOf([...pointers.current.values()]);
    const previous = pinch.current;
    if (pair === undefined || previous === undefined || pair.distance <= 0 || previous.distance <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const from = { x: previous.mid.x - rect.left, y: previous.mid.y - rect.top };
    const to = { x: pair.mid.x - rect.left, y: pair.mid.y - rect.top };
    // The point under the fingers' midpoint stays there while they spread and move.
    setView((current) => {
      const scale = clamp(current.scale * (pair.distance / previous.distance));
      const step = scale / current.scale;
      return { scale, x: to.x - (from.x - current.x) * step, y: to.y - (from.y - current.y) * step };
    });
    pinch.current = pair;
  }

  function release(event: ReactPointerEvent<HTMLDivElement>): void {
    setDragging(false);
    pointers.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    pinch.current = undefined;
    const [remaining] = pointers.current.values();
    drag.current = remaining === undefined ? undefined : { clientX: remaining.x, clientY: remaining.y, view: viewRef.current };
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomCenter(ZOOM_STEP);
      return;
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      zoomCenter(1 / ZOOM_STEP);
      return;
    }
    if (event.key === "0") {
      event.preventDefault();
      setView(fit());
      return;
    }
    if (event.key === "1") {
      event.preventDefault();
      showActual();
      return;
    }
    if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      const dx = event.key === "ArrowLeft" ? -KEY_PAN : event.key === "ArrowRight" ? KEY_PAN : 0;
      const dy = event.key === "ArrowUp" ? -KEY_PAN : event.key === "ArrowDown" ? KEY_PAN : 0;
      setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
      return;
    }
    // Tab stays inside the viewer: the page behind it is inert to the keyboard while it is open.
    if (event.key === "Tab") {
      const nodes = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
      if (nodes.length === 0) return;
      const index = nodes.indexOf(document.activeElement as HTMLElement);
      const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : index === nodes.length - 1 || index === -1 ? 0 : index + 1;
      event.preventDefault();
      nodes[next]?.focus();
    }
  }

  return createPortal(
    <div
      ref={dialog}
      className="diagram-zoom fixed inset-0 z-[60] bg-page"
      role="dialog"
      aria-modal="true"
      aria-label={`${label} 크게 보기`}
      tabIndex={-1}
      data-dragging={dragging ? "true" : undefined}
      onKeyDown={onKeyDown}
    >
      <div
        ref={stage}
        className="diagram-zoom-stage absolute inset-0 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={release}
        onPointerCancel={release}
      >
        <div
          ref={host}
          className="diagram-zoom-art absolute top-0 left-0 origin-top-left"
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        />
      </div>
      <button ref={close} type="button" className="diagram-zoom-close" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
        <Icon name="close" size={18} />
      </button>
      <div className="diagram-zoom-dock">
        <button type="button" className="diagram-zoom-out" onClick={() => zoomCenter(1 / ZOOM_STEP)} aria-label="축소" title="축소 (−)">
          <Icon name="minus" size={16} />
        </button>
        <span className="diagram-zoom-scale" title="배율 — 1을 누르면 100%">{Math.round(view.scale * 100)}%</span>
        <button type="button" className="diagram-zoom-in" onClick={() => zoomCenter(ZOOM_STEP)} aria-label="확대" title="확대 (+)">
          <Icon name="plus" size={16} />
        </button>
        <span className="diagram-zoom-sep" />
        <button type="button" className="diagram-zoom-fit" onClick={() => setView(fit())} aria-label="화면 맞춤" title="화면 맞춤 (0)">
          <Icon name="fit" size={16} />
        </button>
        {canFullscreen ? (
          <>
            <span className="diagram-zoom-sep" />
            <button
              type="button"
              className="diagram-zoom-full"
              onClick={toggleFullscreen}
              aria-label={fullscreen ? "창 전체 닫기" : "창 전체"}
              title={fullscreen ? "창 전체 닫기" : "창 전체"}
            >
              <Icon name={fullscreen ? "shrink" : "expand"} size={16} />
            </button>
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

function clamp(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** `view` scaled by `factor` around the stage point (`cx`, `cy`), which stays under that point. */
function zoomed(view: View, factor: number, cx: number, cy: number): View {
  const scale = clamp(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: cx - (cx - view.x) * ratio, y: cy - (cy - view.y) * ratio };
}

/** `art` at `scale`, centred in a stage of `width` by `height`. */
function centered(art: Art, scale: number, width: number, height: number): View {
  return { scale, x: (width - art.width * scale) / 2, y: (height - art.height * scale) / 2 };
}

/** The two touch points' distance and midpoint, or undefined until there are two. */
function pairOf(points: readonly { readonly x: number; readonly y: number }[]): { distance: number; mid: { x: number; y: number } } | undefined {
  const first = points[0];
  const second = points[1];
  if (first === undefined || second === undefined) return undefined;
  return {
    distance: Math.hypot(first.x - second.x, first.y - second.y),
    mid: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
  };
}

/**
 * Renames every id in the copy and the attributes and styles that point at them, so the viewer's copy keeps its own
 * markers and Mermaid's id-scoped rules instead of borrowing the card's while both are in the page.
 */
function isolate(copy: SVGSVGElement): void {
  const renamed = new Map<string, string>();
  const elements = [copy, ...copy.querySelectorAll<Element>("[id]")];
  for (const [index, element] of elements.entries()) {
    if (element.id !== "") renamed.set(element.id, `${element.id}-view-${index}`);
  }
  for (const element of elements) element.id = renamed.get(element.id) ?? element.id;
  const swap = (text: string): string => text.replace(/#[\w:.-]+/g, (whole) => {
    const next = renamed.get(whole.slice(1));
    return next === undefined ? whole : `#${next}`;
  });
  for (const element of [copy, ...copy.querySelectorAll<Element>("*")]) {
    for (const attribute of [...element.attributes]) {
      if (attribute.name === "id") continue;
      const next = swap(attribute.value);
      if (next !== attribute.value) element.setAttribute(attribute.name, next);
    }
  }
  for (const style of copy.querySelectorAll("style")) style.textContent = swap(style.textContent ?? "");
  for (const name of ["aria-labelledby", "aria-describedby"]) {
    const value = copy.getAttribute(name);
    if (value !== null) copy.setAttribute(name, value.split(/\s+/).map((id) => renamed.get(id) ?? id).join(" "));
  }
}
