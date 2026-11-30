// The shared half of the two console tests: the page's modules are plain JavaScript served as they are (`allowJs`, no
// `checkJs`), so the shapes these tests assert are declared here once instead of cast at every call, and a renamed
// field shows up as one edit rather than twenty.
//
// Also here: the tiny stand-in for the DOM that `transcript.js` is allowed to touch. It is not a browser — it has no
// layout — so it can assert structure and visibility classes, which is where every fold bug lives, and nothing about
// pixels.

import assert from "node:assert/strict";
import * as model from "../src/server/static/model.js";
import * as transcript from "../src/server/static/transcript.js";

export interface Entry {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly text?: string;
  readonly tool?: string;
  readonly args?: string;
  readonly callId?: string;
  readonly isError?: boolean;
  readonly role?: string;
  readonly tag?: string;
  readonly model?: string;
  readonly thinkingLevel?: string;
}

export interface ResultItem {
  readonly id: string;
  readonly at: number;
  readonly text: string;
  readonly isError: boolean;
}

export interface ToolItem {
  readonly kind: "tool";
  readonly id: string;
  readonly at: number;
  readonly tool: string;
  readonly args: string;
  readonly summary: string;
  readonly status: "running" | "done" | "error";
  readonly result?: ResultItem;
}

export interface ThoughtItem {
  readonly kind: "thinking";
  readonly id: string;
  readonly at: number;
  readonly text: string;
}

export type Item = ToolItem | ThoughtItem;

export interface RunSummary {
  readonly steps: number;
  readonly tools: number;
  readonly errors: number;
  readonly thoughts: number;
  readonly thoughtChars: number;
  readonly lastProgress: string;
  readonly error?: { readonly tool: string; readonly line: string };
}

export interface Row {
  readonly kind: string;
  readonly id: string;
  /** Unique across the conversations the All view mixes: `<tag>:<id>`, or the id alone in a single conversation. */
  readonly key?: string;
  readonly at: number;
  readonly role?: string;
  readonly tag?: string;
  readonly text?: string;
  readonly chars?: number;
  readonly items?: readonly Item[];
  readonly summary?: RunSummary;
  readonly reportState?: string;
  readonly reportBody?: string;
}

export interface StepRow extends Row {
  readonly kind: "steps";
  readonly items: readonly Item[];
  readonly summary: RunSummary;
}

export type Levels = { readonly [role: string]: string };

export interface Folded {
  readonly rows: readonly Row[];
  readonly working: boolean;
  readonly runningRowId?: string;
}

export const ROLE_DEFAULTS = model.ROLE_DEFAULTS as Levels;
export const FOLD_LEVELS = model.FOLD_LEVELS as readonly string[];

export const buildRows = model.buildRows as unknown as (entries: readonly Entry[], options?: { readonly role?: string }) => Folded;
export const defaultLevel = model.defaultLevel as unknown as (kind: string, role?: string) => string;
export const toggleFold = model.toggleFold as unknown as (level: string) => string;
export const reportState = model.reportState as unknown as (text: unknown) => string | undefined;
export const reportBody = model.reportBody as unknown as (text: unknown) => string;
export interface Usage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}
export const cacheHitRate = model.cacheHitRate as unknown as (usage: Usage) => number;
export const contextUsePercent = model.contextUsePercent as unknown as (usage: Usage, contextWindow?: number) => number | undefined;
export type View = { readonly kind: "main" } | { readonly kind: "all" } | { readonly kind: "ticket"; readonly id: string };
export interface ComposerRoute {
  readonly destination: "executor" | "main";
  readonly executorAvailable: boolean;
  readonly chip: string | undefined;
  readonly hint: string;
  readonly placeholder: string;
  readonly note: string | undefined;
}
export const composerRoute = model.composerRoute as unknown as (view: View, status: string | undefined, target: "ticket" | "main") => ComposerRoute;

/** A conversation entry as the core serves it: `entry({ id: "1.1", kind: "tool_call", tool: "bash" })`. */
export const entry = (over: Partial<Entry> & Pick<Entry, "id" | "kind">): Entry => ({ at: 1_000, ...over });

export const isStep = (row: Row | undefined): row is StepRow => row?.kind === "steps" && row.items !== undefined;

/** The one run in `rows`, asserting there is exactly one and that it is a run. */
export function runOf(rows: readonly Row[], index = 0): StepRow {
  const runs = rows.filter(isStep);
  assert.ok(runs[index] !== undefined, `expected a steps row at ${index}`);
  return runs[index]!;
}

// ---- the DOM stand-in -------------------------------------------------------------------------------------------

export interface Fake {
  readonly tagName: string;
  className: string;
  readonly children: Fake[];
  readonly attrs: Map<string, string>;
  readonly listeners: Map<string, ((event: unknown) => void)[]>;
  open: boolean;
  /** Whether the last click was consumed by a handler (a thought row sets its level instead of toggling the element). */
  defaultPrevented: boolean;
  readonly title: string;
  readonly type: string;
  readonly html: string;
  textContent: string;
  innerHTML: string;
  append(...nodes: Fake[]): void;
  prepend(node: Fake): void;
  replaceChildren(...nodes: Fake[]): void;
  remove(): void;
  setAttribute(key: string, value: string): void;
  getAttribute(key: string): string | undefined;
  readonly classList: { contains(name: string): boolean; add(name: string): void; remove(name: string): void; toggle(name: string, on?: boolean): void };
  addEventListener(type: string, listener: (event: unknown) => void): void;
  click(): void;
}

const CLASS = /[A-Za-z0-9_-]+/g;
export const classes = (className: string): string[] => className.match(CLASS) ?? [];

class Node_ implements Fake {
  tagName: string;
  className = "";
  children: Fake[] = [];
  parent?: Fake;
  attrs = new Map<string, string>();
  listeners = new Map<string, ((event: unknown) => void)[]>();
  open = false;
  defaultPrevented = false;
  title = "";
  type = "";
  html = "";
  #own = "";

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: Fake[]): void {
    for (const node of nodes) {
      (node as unknown as { parent?: Fake }).parent = this;
      this.children.push(node);
    }
  }

  prepend(node: Fake): void {
    (node as unknown as { parent?: Fake }).parent = this;
    this.children.unshift(node);
  }

  replaceChildren(...nodes: Fake[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  remove(): void {
    const parent = this.parent;
    if (parent === undefined) return;
    const at = parent.children.indexOf(this);
    if (at !== -1) parent.children.splice(at, 1);
  }

  setAttribute(key: string, value: string): void {
    this.attrs.set(key, String(value));
  }

  getAttribute(key: string): string | undefined {
    return this.attrs.get(key);
  }

  set textContent(value: string) {
    this.#own = String(value);
    this.children.length = 0;
  }

  get textContent(): string {
    return [this.#own, ...this.children.map((child) => child.textContent)].join("");
  }

  set innerHTML(value: string) {
    this.html = String(value);
  }

  get innerHTML(): string {
    return this.html;
  }

  get classList() {
    const has = (name: string) => classes(this.className).includes(name);
    const set = (name: string, on: boolean) => {
      const names = classes(this.className).filter((each) => each !== name);
      if (on) names.push(name);
      this.className = names.join(" ");
    };
    return { contains: has, add: (name: string) => set(name, true), remove: (name: string) => set(name, false), toggle: (name: string, on = !has(name)) => set(name, on) };
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  click(): void {
    let defaultPrevented = false;
    const event = { target: this, preventDefault: () => { defaultPrevented = true; } };
    for (const listener of this.listeners.get("click") ?? []) listener(event);
    this.defaultPrevented = defaultPrevented;
  }
}

/** Installs the stand-in on `globalThis.document`; every test file calls it once, before drawing anything. */
export function installDocument(): void {
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new Node_(tag),
    createDocumentFragment: () => new Node_("#fragment"),
  };
}

export const walk = (node: Fake): Fake[] => [node, ...node.children.flatMap(walk)];
export const tagged = (root: Fake, name: string): Fake[] => walk(root).filter((node) => classes(node.className).includes(name));
export function only(root: Fake, name: string): Fake {
  const found = tagged(root, name);
  assert.equal(found.length, 1, `exactly one .${name}, found ${found.length}`);
  return found[0]!;
}

export interface DrawOptions {
  readonly overrides?: Map<string, string>;
  readonly runningRowId?: string;
  readonly onToggle?: (id: string, role: string | undefined, kind: string) => void;
  readonly cards?: Map<string, boolean>;
  readonly onCard?: (id: string, open: boolean) => void;
  readonly role?: string;
  /** Draw every row at this level, as if each had been clicked to it. */
  readonly level?: "folded" | "lines";
}

export interface Drawn {
  readonly rows: readonly Row[];
  readonly root: Fake;
  readonly working: boolean;
  readonly runningRowId?: string;
}

/** Builds the rows with `buildRows` and draws them with the real `renderRows`, exactly as `app.js` does. */
export function draw(entries: readonly Entry[], options: DrawOptions = {}): Drawn {
  const folded = buildRows(entries, { role: options.role ?? "main" });
  const root = (transcript.renderRows as unknown as (rows: readonly Row[], settings: unknown) => Fake)(folded.rows, {
    overrides: options.overrides ?? new Map(options.level === undefined ? [] : folded.rows.map((row) => [row.key ?? row.id, options.level])),
    runningRowId: options.runningRowId ?? folded.runningRowId,
    onToggle: options.onToggle ?? (() => undefined),
    cards: options.cards ?? new Map(),
    onCard: options.onCard ?? (() => undefined),
  });
  return { rows: folded.rows, root, working: folded.working, runningRowId: folded.runningRowId };
}
