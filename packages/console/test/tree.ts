// What a component draws, without a browser or a DOM: the page's `.tsx` modules are loaded through Vite's server-side
// transform (`load`), and a component's element is expanded into plain nodes (`draw`) by calling every function
// component the way React would. The nodes answer what the tests ask of a DOM element: class names, text, attributes,
// `open`, and the handlers a click or a toggle would run. Components are called inside one real server render, so the
// few that hold state (`useState`) work; a setter is a no-op there, which is why those components keep their view a pure
// function of props (`OutputView`, `ModelsView`, `ShortcutList`) and the tests drive that.

import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createElement, Fragment, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { createServer, type ViteDevServer } from "vite";

const PACKAGE = fileURLToPath(new URL("..", import.meta.url));

// Each test file runs in its own process, and every process starts a Vite server. Vite's dependency optimizer commits its
// cache by renaming `node_modules/.vite/deps`, so servers that share that folder race on a cold cache (ENOENT/ENOTEMPTY).
// A cache folder per process removes the sharing instead of retrying around it.
const CACHE = join(tmpdir(), `pivot-console-vite-${process.pid}`);

let server: Promise<ViteDevServer> | undefined;

/** The module at `path` (below `src/`), transformed for Node by Vite as the browser build would transform it. */
export async function load<T>(path: string): Promise<T> {
  server ??= createServer({
    root: PACKAGE,
    cacheDir: CACHE,
    configFile: false,
    appType: "custom",
    logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [react()],
  });
  return (await (await server).ssrLoadModule(`/src/${path}`)) as T;
}

/** Closes the transform server: call once, when the file's tests are done. */
export async function closeLoader(): Promise<void> {
  await (await server)?.close();
  await rm(CACHE, { recursive: true, force: true });
}

export interface Fake {
  readonly tagName: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly children: Fake[];
  readonly className: string;
  readonly textContent: string;
  open: boolean;
  defaultPrevented: boolean;
  getAttribute(name: string): string | undefined;
  /** Runs the element's `onClick` as a browser would call it. */
  click(): void;
  /** Runs the element's `onToggle`/`onChange` handler (`name` without the `on`) with the element as its target. */
  fire(name: string): void;
}

const CLASS = /\S+/g;
export const classes = (className: string): string[] => className.match(CLASS) ?? [];

function textNode(text: string): Fake {
  return { tagName: "#text", props: {}, children: [], className: "", textContent: text, open: false, defaultPrevented: false, getAttribute: () => undefined, click: () => undefined, fire: () => undefined };
}

function elementNode(tagName: string, props: Readonly<Record<string, unknown>>, children: Fake[]): Fake {
  const raw = props.dangerouslySetInnerHTML;
  const html = typeof raw === "object" && raw !== null && "__html" in raw ? String(raw.__html) : "";
  const node: Fake = {
    tagName,
    props,
    children,
    className: typeof props.className === "string" ? props.className : "",
    textContent: html + children.map((child) => child.textContent).join(""),
    open: props.open === true,
    defaultPrevented: false,
    getAttribute(name) {
      const value = props[name];
      if (value === undefined || value === null) return undefined;
      if (value === false && !name.startsWith("aria-") && !name.startsWith("data-")) return undefined;
      return value === true && !name.startsWith("aria-") && !name.startsWith("data-") ? "" : String(value);
    },
    click() {
      const handler = props.onClick;
      if (typeof handler !== "function") return;
      handler({
        currentTarget: node,
        target: node,
        preventDefault: () => {
          node.defaultPrevented = true;
        },
        stopPropagation: () => undefined,
      });
    },
    fire(name) {
      const handler = props[`on${name[0]?.toUpperCase()}${name.slice(1)}`];
      if (typeof handler === "function") handler({ currentTarget: node, target: node });
    },
  };
  return node;
}

type Component = (props: unknown) => ReactNode;

/** A memoized component is an object whose `type` is the function to call; `undefined` for anything else. */
function memoInner(value: unknown): Component | undefined {
  if (typeof value !== "object" || value === null || !("$$typeof" in value) || !("type" in value)) return undefined;
  if (value.$$typeof !== Symbol.for("react.memo")) return undefined;
  return typeof value.type === "function" ? (value.type as Component) : undefined;
}

function expand(node: ReactNode): Fake[] {
  if (node === null || node === undefined || typeof node === "boolean") return [];
  if (typeof node === "string" || typeof node === "number") return [textNode(String(node))];
  if (Array.isArray(node)) return node.flatMap(expand);
  if (!isValidElement(node)) return [];
  const { type } = node;
  const props = node.props as Record<string, unknown> & { children?: ReactNode };
  if (type === Fragment) return expand(props.children);
  const inner = memoInner(type);
  if (inner !== undefined) return expand(inner(props));
  if (typeof type === "function") return expand((type as (props: unknown) => ReactNode)(props));
  if (typeof type === "string") return [elementNode(type, props, expand(props.children))];
  return expand(props.children);
}

/** The nodes `element` draws, under one `div` standing for the box a part is given. */
export function draw(element: ReactNode): Fake {
  let drawn: Fake[] = [];
  renderToStaticMarkup(
    createElement(() => {
      drawn = expand(element);
      return null;
    }),
  );
  return elementNode("div", {}, drawn);
}

export const walk = (node: Fake): Fake[] => [node, ...node.children.flatMap(walk)];
export const tagged = (root: Fake, name: string): Fake[] => walk(root).filter((node) => classes(node.className).includes(name));

export function only(root: Fake, name: string): Fake {
  const found = tagged(root, name);
  if (found.length !== 1) throw new Error(`exactly one .${name}, found ${found.length}`);
  return found[0] as Fake;
}

// A surface drawn by the official React renderer (`@a2ui/react`) subscribes to signals, so it cannot be expanded by
// calling the functions the way `draw` does: it is mounted in a DOM instead. jsdom gives the process a `window`; the
// page's modules still come from Vite's transform, and React is the same instance the test imports.
let dom: JSDOM | undefined;

function ensureDom(): void {
  if (dom !== undefined) return;
  dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
  const window = dom.window;
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = window;
  globals.document = window.document;
  Object.defineProperty(globalThis, "navigator", { value: window.navigator, configurable: true });
  for (const name of ["HTMLElement", "Element", "Node", "CustomEvent", "Event", "MutationObserver", "DocumentFragment"]) {
    globals[name] = (window as unknown as Record<string, unknown>)[name];
  }
  globals.customElements = window.customElements;
  globals.getComputedStyle = window.getComputedStyle.bind(window);
  globals.requestAnimationFrame = (callback: (time: number) => void) => setTimeout(() => callback(Date.now()), 0);
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  mountWindow = window as unknown as Window & typeof globalThis;
}

/** The window the mounted tests dispatch events in, set up with the DOM in `ensureDom`. */
let mountWindow: Window & typeof globalThis | undefined;

const domWindow = (): Window & typeof globalThis => {
  if (mountWindow === undefined) throw new Error("mount() was called before the DOM was set up");
  return mountWindow;
};

/** The DOM node as the plain node tree the tests read: tag name, classes, text, attributes and `open`. */
function fromDom(node: Node): Fake[] {
  if (node.nodeType === 3) return [textNode(node.textContent ?? "")];
  if (node.nodeType !== 1) return [];
  const element = node as Element;
  const props: Record<string, unknown> = {};
  for (const attribute of Array.from(element.attributes)) props[attribute.name] = attribute.value;
  const children = Array.from(element.childNodes).flatMap(fromDom);
  return [{
    tagName: element.tagName.toLowerCase(),
    props,
    children,
    className: element.getAttribute("class") ?? "",
    textContent: element.textContent ?? "",
    open: (element as unknown as { open?: unknown }).open === true,
    defaultPrevented: false,
    getAttribute: (name: string) => element.getAttribute(name) ?? undefined,
    // A mounted element answers a click or a change the way a browser does: the event bubbles to React's root listener.
    click: () => {
      const window = domWindow();
      element.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    },
    fire: (name: string) => {
      const window = domWindow();
      element.dispatchEvent(new window.Event(name, { bubbles: true }));
    },
  }];
}

// The page's modules are loaded through Vite after this file, and `@a2ui/react` takes its host element base class
// (`HTMLElement`) when it is first evaluated: without a DOM by then, its custom elements are plain classes jsdom
// refuses to upgrade. The window therefore exists before any module of the page is loaded.
ensureDom();

/** Mounts `element` in a DOM and reads what it drew. The caller unmounts with `unmount` when a test redraws. */
export async function mount(element: ReactNode): Promise<Fake> {
  ensureDom();
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return elementNode("div", {}, fromDom(container));
}
