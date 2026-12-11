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
