// A picture in a card, and the same picture large over the page: a diagram or an image is copied into a stage, moved and
// scaled by one transform, zoomed by wheel, pinch or the dock, panned by dragging, and a file's own document fills the
// stage in a frame. Every one of them closes on Escape, the close button or a click beside the picture, and gives focus
// back to the card that opened it (#392, #414).
import { ignoredKey, matchesKey, matchesShortcut } from "../state/shortcuts.ts";
import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useConsole } from "../lib/console.tsx";
import { Icon } from "./icons.tsx";

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const KEY_PAN = 48;
// Fit leaves the picture off every edge: 48 px on a wide screen, half that where the stage itself is a phone.
const FIT_PAD = 48;
const FIT_PAD_PHONE = 24;
// A press that travels less than this before it is released clicked the stage instead of dragging the picture.
const CLICK_SLOP = 4;

/** What the viewer places itself: the picture's own node, and the size it was drawn at. */
interface Art {
  readonly node: Element;
  readonly width: number;
  readonly height: number;
}

/** What the viewer shows large: a picture it places by a transform, or a file's document filling the stage. */
export type Large =
  | ({ readonly kind: "art" } & Art)
  | { readonly kind: "frame"; readonly title: string; readonly html: string };

// A frame is a browsing context of its own: once the reader clicks into the document, its key events never reach this
// page, so Escape would stop closing the viewer in the middle of reading (#421). The document therefore carries one
// script of the viewer's, named by a per-open nonce in its policy; the document's own scripts stay blocked by that same
// policy, and its opaque origin keeps it away from this one. That script reports Escape here.
export const PICTURE_CLOSE = "pivot:picture-close";

/** The one script a document frame carries: it reports the key it cannot send, and nothing else. */
export const pictureCloseBridge = (nonce: string): string =>
  `<script nonce="${nonce}">addEventListener("keydown",function(event){if(event.key!=="Escape")return;event.preventDefault();parent.postMessage("${PICTURE_CLOSE}","*")},true)</script>`;

type Positioned = Extract<Large, { readonly kind: "art" }>;

/** One placement of the copy: its scale and its top-left corner in the stage. */
interface View {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/**
 * An image at the size the browser loaded it, for the viewer to place: `1:1` is then its own pixels, and the card's
 * width rule no longer holds it. Undefined while the image has no size to show (it has not loaded, or it failed).
 */
export function imageLarge(image: HTMLImageElement): Large | undefined {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  if (width <= 0 || height <= 0) return undefined;
  const copy = document.createElement("img");
  copy.src = image.src;
  copy.alt = image.alt;
  copy.style.width = `${width}px`;
  copy.style.height = `${height}px`;
  copy.style.maxWidth = "none";
  copy.style.display = "block";
  return { kind: "art", node: copy, width, height };
}

/** A picture fitted to its card that opens large on a click, Enter or Space. */
export function DiagramZoom({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const card = useRef<HTMLButtonElement>(null);
  const [large, setLarge] = useState<Large>();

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
    setLarge({ kind: "art", node: copy, width, height });
  }

  return (
    <>
      <button ref={card} type="button" className="diagramwrap" aria-label={`${label} 크게 보기`} title="크게 보기" onClick={open}>
        {children}
        <span className="diagram-open">
          <Icon name="expand" size={14} />
        </span>
      </button>
      {large === undefined ? null : <PictureViewer large={large} label={label} returnTo={card} onClose={() => setLarge(undefined)} />}
    </>
  );
}

/** One picture large over the page, closed and returned to the card that opened it. */
export function PictureViewer({
  large,
  label,
  returnTo,
  onClose,
}: {
  readonly large: Large;
  readonly label: string;
  readonly returnTo: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}) {
  if (large.kind === "frame") {
    return (
      <Overlay label={label} returnTo={returnTo} onClose={onClose}>
        <FrameStage title={large.title} html={large.html} onClose={onClose} />
      </Overlay>
    );
  }
  return <ArtViewer large={large} label={label} returnTo={returnTo} onClose={onClose} />;
}

/**
 * A file's own document, filling the stage. Its script reports the Escape its own browsing context would otherwise keep
 * (see `PICTURE_CLOSE`), so the key closes the viewer wherever the reader's focus is.
 */
function FrameStage({ title, html, onClose }: { readonly title: string; readonly html: string; readonly onClose: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    function onMessage(event: MessageEvent): void {
      if (event.source !== frame.current?.contentWindow || event.data !== PICTURE_CLOSE) return;
      onClose();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onClose]);
  return <iframe ref={frame} className="diagram-zoom-frame absolute inset-0" title={title} sandbox="allow-scripts" srcDoc={html} />;
}

/** The viewer's chrome: a modal over the page, its close, and whatever stage and dock the picture needs. */
function Overlay({
  label,
  returnTo,
  onClose,
  dock,
  dragging,
  onKeys,
  children,
}: {
  readonly label: string;
  readonly returnTo: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly dock?: ReactNode;
  readonly dragging?: boolean;
  readonly onKeys?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  readonly children: ReactNode;
}) {
  const { actions } = useConsole();
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);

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

  // The page behind the viewer does not scroll, whichever stage is in front.
  useLayoutEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);

  // The viewer is a modal in the app's own guard (#392): the page behind it is inert and its shortcuts hear nothing
  // while this is open. Focus goes back only after that change has rendered, or an inert opener cannot take it.
  useLayoutEffect(() => {
    actions.setPictureOpen(true);
    close.current?.focus();
    const back = returnTo.current;
    return () => {
      actions.setPictureOpen(false);
      requestAnimationFrame(() => {
        if (back?.isConnected) back.focus();
      });
    };
  }, [actions, returnTo]);

  // On the document, not the dialog: a click on the stage leaves focus on the page body, and Escape must still close.
  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (!matchesShortcut("picture-close", event)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  function toggleFullscreen(): void {
    const node = dialog.current;
    if (node === null) return;
    if (document.fullscreenElement === node) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    void node.requestFullscreen().catch(() => undefined);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (ignoredKey(event.nativeEvent)) return;
    onKeys?.(event);
    // Tab stays inside the viewer: the page behind it is inert to the keyboard while it is open. A file's document is
    // not a stop of its own: a key pressed inside its frame never reaches the viewer, so Escape would stop closing it.
    if (!matchesShortcut("picture-focus", event.nativeEvent)) return;
    const nodes = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [])];
    if (nodes.length === 0) return;
    const index = nodes.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : index === nodes.length - 1 || index === -1 ? 0 : index + 1;
    event.preventDefault();
    nodes[next]?.focus();
  }

  return createPortal(
    <div
      ref={dialog}
      className="diagram-zoom fixed inset-0 z-[60] bg-page"
      role="dialog"
      aria-modal="true"
      aria-label={`${label} 크게 보기`}
      tabIndex={-1}
      data-dragging={dragging === true ? "true" : undefined}
      onKeyDown={onKeyDown}
    >
      {children}
      <button ref={close} type="button" className="diagram-zoom-close" onClick={onClose} aria-label="닫기" title="닫기 (Esc)">
        <Icon name="close" size={18} />
      </button>
      {dock === undefined ? null : (
        <div className="diagram-zoom-dock">
          {dock}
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
      )}
    </div>,
    document.body,
  );
}

/** A picture the viewer places itself, with the dock that fits it, shows it at 100%, and steps its scale. */
function ArtViewer({ large, label, returnTo, onClose }: {
  readonly large: Positioned;
  readonly label: string;
  readonly returnTo: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const viewRef = useRef(view);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ clientX: number; clientY: number; view: View } | undefined>(undefined);
  const pinch = useRef<{ distance: number; mid: { x: number; y: number } } | undefined>(undefined);
  // The press that may turn out to be a click beside the picture rather than a drag of it. It is not `drag`: the stage
  // captures the pointer, so every later event targets the stage and only the press itself says what was under it.
  const press = useRef<{ readonly onStage: boolean; readonly x: number; readonly y: number; moved: boolean } | undefined>(undefined);

  // The placement that shows the whole picture, never larger than its own size.
  const fit = useCallback((): View => {
    const rect = stage.current?.getBoundingClientRect();
    const width = rect?.width ?? 0;
    const height = rect?.height ?? 0;
    if (width <= 0 || height <= 0) return { scale: 1, x: 0, y: 0 };
    const pad = width < 720 ? FIT_PAD_PHONE : FIT_PAD;
    return centered(large, Math.min((width - pad * 2) / large.width, (height - pad * 2) / large.height, 1), width, height);
  }, [large]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useLayoutEffect(() => {
    host.current?.replaceChildren(large.node);
    const place = (): void => setView(fit());
    place();
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      large.node.remove();
    };
  }, [large, fit]);

  // React's wheel listener is passive, so the page would zoom instead of the picture: this one can refuse that.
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

  function zoomCenter(factor: number): void {
    const rect = stage.current?.getBoundingClientRect();
    setView((current) => zoomed(current, factor, (rect?.width ?? 0) / 2, (rect?.height ?? 0) / 2));
  }

  function showActual(): void {
    const rect = stage.current?.getBoundingClientRect();
    setView(centered(large, 1, rect?.width ?? large.width, rect?.height ?? large.height));
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // A press on the stage would otherwise leave focus on the page body, where Tab escapes the viewer.
    event.currentTarget.closest<HTMLElement>("[role='dialog']")?.focus({ preventScroll: true });
    setDragging(true);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // The stage is the viewer's backdrop, but a press on the picture or on the dock is not a click beside it.
    if (pointers.current.size === 1) press.current = { onStage: event.target === event.currentTarget, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size === 1) {
      drag.current = { clientX: event.clientX, clientY: event.clientY, view: viewRef.current };
      pinch.current = undefined;
      return;
    }
    if (pointers.current.size === 2) {
      drag.current = undefined;
      press.current = undefined;
      pinch.current = pairOf([...pointers.current.values()]);
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const point = pointers.current.get(event.pointerId);
    if (point === undefined) return;
    const pressed = press.current;
    if (pressed !== undefined && (Math.abs(event.clientX - pressed.x) > CLICK_SLOP || Math.abs(event.clientY - pressed.y) > CLICK_SLOP)) pressed.moved = true;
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
    const clicked = press.current !== undefined && !press.current.moved && press.current.onStage && remaining === undefined;
    if (remaining === undefined) press.current = undefined;
    drag.current = remaining === undefined ? undefined : { clientX: remaining.x, clientY: remaining.y, view: viewRef.current };
    if (clicked) onClose();
  }

  function onKeys(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!["picture-zoom", "picture-fit", "picture-pan"].some((id) => matchesShortcut(id, event.nativeEvent))) return;
    if (matchesShortcut("picture-zoom", event.nativeEvent)) {
      event.preventDefault();
      zoomCenter(event.key === "+" || event.key === "=" ? ZOOM_STEP : 1 / ZOOM_STEP);
      return;
    }
    if (matchesKey(event.nativeEvent, "0")) {
      event.preventDefault();
      setView(fit());
      return;
    }
    if (matchesKey(event.nativeEvent, "1")) {
      event.preventDefault();
      showActual();
      return;
    }
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const dx = event.key === "ArrowLeft" ? -KEY_PAN : event.key === "ArrowRight" ? KEY_PAN : 0;
    const dy = event.key === "ArrowUp" ? -KEY_PAN : event.key === "ArrowDown" ? KEY_PAN : 0;
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
  }

  return (
    <Overlay
      label={label}
      returnTo={returnTo}
      onClose={onClose}
      dragging={dragging}
      onKeys={onKeys}
      dock={
        <>
          <button type="button" className="diagram-zoom-out" onClick={() => zoomCenter(1 / ZOOM_STEP)} aria-label="축소" title="축소 (−)">
            <Icon name="minus" size={16} />
          </button>
          <span className="diagram-zoom-scale" title="배율">
            {Math.round(view.scale * 100)}%
          </span>
          <button type="button" className="diagram-zoom-in" onClick={() => zoomCenter(ZOOM_STEP)} aria-label="확대" title="확대 (+)">
            <Icon name="plus" size={16} />
          </button>
          <span className="diagram-zoom-sep" />
          <button type="button" className="diagram-zoom-fit" onClick={() => setView(fit())} aria-label="화면 맞춤" title="화면 맞춤 (0)">
            <Icon name="fit" size={16} />
          </button>
          <button type="button" className="diagram-zoom-actual" onClick={showActual} aria-label="실제 크기" title="실제 크기 (1)">
            1:1
          </button>
        </>
      }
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
    </Overlay>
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
