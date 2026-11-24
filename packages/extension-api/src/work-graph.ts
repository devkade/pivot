import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GRAPH_FILE, PROGRESS_FILE } from "./graph-file.ts";

export type Item = { readonly id: string; readonly text: string };

export type CriterionNode = {
  readonly id: string;
  readonly serves: readonly string[];
  readonly scenario: string;
  readonly passCondition: string;
  readonly expectedEvidence: string;
  readonly dependsOn?: readonly string[];
  readonly writes?: readonly string[];
  readonly scope?: string;
  readonly assumption?: string;
};

export type Change = { readonly reason: string };

export type GraphValue = {
  readonly items: readonly Item[];
  readonly nodes: readonly CriterionNode[];
  readonly changes: readonly Change[];
};

export type GraphRead =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "graph"; readonly graph: GraphValue };


export const PROGRESS_STATUSES = ["pending", "in_progress", "claimed", "failed"] as const;
export type ProgressStatus = (typeof PROGRESS_STATUSES)[number];

export type NodeProgress = { readonly status: ProgressStatus; readonly artifact?: string; readonly note?: string };
export type Progress = Readonly<Record<string, NodeProgress>>;

export type ProgressRead = { readonly kind: "progress"; readonly progress: Progress } | { readonly kind: "unreadable" };


export function graphPath(workDir: string): string {
  return join(workDir, GRAPH_FILE);
}

export function progressPath(workDir: string): string {
  return join(workDir, PROGRESS_FILE);
}

export async function readProgress(workDir: string): Promise<ProgressRead> {
  let raw: string;
  try {
    raw = await readFile(progressPath(workDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "progress", progress: {} };
    return { kind: "unreadable" };
  }
  const progress = parseProgress(raw);
  return progress === undefined ? { kind: "unreadable" } : { kind: "progress", progress };
}

function parseProgress(text: string): Progress | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const result: Record<string, NodeProgress> = {};
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) return undefined;
    const entry = value as Record<string, unknown>;
    if (!PROGRESS_STATUSES.includes(entry.status as ProgressStatus)) return undefined;
    if ((entry.artifact !== undefined && typeof entry.artifact !== "string") || (entry.note !== undefined && typeof entry.note !== "string")) return undefined;
    result[id] = {
      status: entry.status as ProgressStatus,
      ...(entry.artifact === undefined ? {} : { artifact: entry.artifact }),
      ...(entry.note === undefined ? {} : { note: entry.note }),
    };
  }
  return result;
}

export async function writeProgress(workDir: string, progress: Progress): Promise<void> {
  await writeAtomic(progressPath(workDir), `${JSON.stringify(progress, null, 2)}\n`);
}


export async function updateProgress(workDir: string, change: (progress: Progress) => Progress): Promise<ProgressRead> {
  return serialized(workDir, async () => {
    const read = await readProgress(workDir);
    if (read.kind === "unreadable") return read;
    const progress = change(read.progress);
    await writeProgress(workDir, progress);
    return { kind: "progress", progress };
  });
}

export async function readGraphText(workDir: string): Promise<string | undefined> {
  try {
    return await readFile(graphPath(workDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readGraph(workDir: string): Promise<GraphRead> {
  let raw: string;
  try {
    raw = await readFile(graphPath(workDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "none" };
    return { kind: "unreadable" };
  }
  const graph = parseGraph(raw);
  return graph === undefined ? { kind: "unreadable" } : { kind: "graph", graph };
}

export function parseGraph(text: string): GraphValue | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.items) || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.changes)) return undefined;
  const items = parsed.items.map(parseItem);
  const nodes = parsed.nodes.map(parseNode);
  const changes = parsed.changes.map(parseChange);
  if (items.includes(undefined) || nodes.includes(undefined) || changes.includes(undefined)) return undefined;
  return { items: items as Item[], nodes: nodes as CriterionNode[], changes: changes as Change[] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : undefined;
}

function parseItem(value: unknown): Item | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.text !== "string") return undefined;
  return { id: value.id, text: value.text };
}

function parseChange(value: unknown): Change | undefined {
  if (!isRecord(value) || typeof value.reason !== "string") return undefined;
  return { reason: value.reason };
}

function parseNode(value: unknown): CriterionNode | undefined {
  if (!isRecord(value)) return undefined;
  const serves = strings(value.serves);
  const dependsOn = value.dependsOn === undefined ? [] : strings(value.dependsOn);
  const writes = value.writes === undefined ? [] : strings(value.writes);
  if (typeof value.id !== "string" || serves === undefined || dependsOn === undefined || writes === undefined) return undefined;
  if (typeof value.scenario !== "string" || typeof value.passCondition !== "string" || typeof value.expectedEvidence !== "string") return undefined;
  if (value.assumption !== undefined && typeof value.assumption !== "string") return undefined;
  if (value.scope !== undefined && typeof value.scope !== "string") return undefined;
  return {
    id: value.id,
    serves,
    scenario: value.scenario,
    passCondition: value.passCondition,
    expectedEvidence: value.expectedEvidence,
    dependsOn,
    writes,
    ...(value.scope === undefined ? {} : { scope: value.scope }),
    ...(value.assumption === undefined ? {} : { assumption: value.assumption }),
  };
}

export async function writeGraph(workDir: string, graph: GraphValue): Promise<void> {
  await writeAtomic(graphPath(workDir), `${JSON.stringify({ items: graph.items, nodes: graph.nodes, changes: graph.changes }, null, 2)}\n`);
}

let counter = 0;

async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  counter += 1;
  const temporary = `${path}.${process.pid}.${counter}.tmp`;
  await writeFile(temporary, text, "utf8");
  await rename(temporary, path);
}

const tails = new Map<string, Promise<unknown>>();

export function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(work, work);
  const tail = run.catch(() => undefined);
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}
