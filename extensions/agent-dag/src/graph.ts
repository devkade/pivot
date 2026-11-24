import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GRAPH_FILE } from "@pivot/extension-api";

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

export type AuditProblem = {
  readonly kind: "empty" | "duplicate" | "empty-id" | "missing" | "cycle" | "write-conflict" | "blank" | "no-serves" | "unknown-item" | "uncovered";
  readonly detail: string;
};

export function graphPath(workDir: string): string {
  return join(workDir, GRAPH_FILE);
}

export function audit(graph: Pick<GraphValue, "items" | "nodes">): readonly AuditProblem[] {
  const { items, nodes } = graph;
  const problems: AuditProblem[] = [];
  if (items.length === 0) problems.push({ kind: "empty", detail: "the graph has no items: split the request into numbered items first" });

  problems.push(...duplicates("item", items.map((item) => item.id)));
  problems.push(...duplicates("node", nodes.map((node) => node.id)));
  const itemIds = new Set(items.map((item) => item.id));
  const nodeIds = new Set(nodes.map((node) => node.id));

  for (const item of items) {
    if (item.id.trim() === "") problems.push({ kind: "empty-id", detail: "an item has an empty id" });
  }
  for (const node of nodes) {
    if (node.id.trim() === "") problems.push({ kind: "empty-id", detail: "a node has an empty id" });
    for (const field of ["scenario", "passCondition", "expectedEvidence"] as const) {
      if (node[field].trim() === "") problems.push({ kind: "blank", detail: `node "${node.id}" has an empty ${field}` });
    }
    if (node.scope !== undefined && node.scope.trim() === "") problems.push({ kind: "blank", detail: `node "${node.id}" has an empty scope` });
    if (node.serves.length === 0) problems.push({ kind: "no-serves", detail: `node "${node.id}" serves no item` });
    for (const served of node.serves) {
      if (!itemIds.has(served)) problems.push({ kind: "unknown-item", detail: `node "${node.id}" serves "${served}", which is not an item` });
    }
    for (const dependency of node.dependsOn ?? []) {
      if (!nodeIds.has(dependency)) problems.push({ kind: "missing", detail: `node "${node.id}" depends on "${dependency}", which is not in the graph` });
    }
  }

  const served = new Set(nodes.flatMap((node) => node.serves));
  for (const item of items) {
    if (!served.has(item.id)) problems.push({ kind: "uncovered", detail: `item "${item.id}" is served by no node` });
  }

  problems.push(...cycles(nodes));
  problems.push(...writeConflicts(nodes));
  return problems;
}

function duplicates(what: string, ids: readonly string[]): readonly AuditProblem[] {
  const seen = new Map<string, number>();
  for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);
  return [...seen].filter(([, count]) => count > 1).map(([id, count]) => ({ kind: "duplicate" as const, detail: `${what} id "${id}" appears ${count} times` }));
}

function cycles(nodes: readonly CriterionNode[]): readonly AuditProblem[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const state = new Map<string, "visiting" | "done">();
  const problems: AuditProblem[] = [];
  const reported = new Set<string>();

  const walk = (id: string, path: readonly string[]): void => {
    const mark = state.get(id);
    if (mark === "done") return;
    if (mark === "visiting") {
      const at = path.indexOf(id);
      const loop = [...path.slice(at === -1 ? 0 : at), id].join(" depends on ");
      if (!reported.has(loop)) {
        reported.add(loop);
        problems.push({ kind: "cycle", detail: `cycle: ${loop}` });
      }
      return;
    }
    state.set(id, "visiting");
    for (const dependency of byId.get(id)?.dependsOn ?? []) {
      if (byId.has(dependency)) walk(dependency, [...path, id]);
    }
    state.set(id, "done");
  };
  for (const node of nodes) walk(node.id, []);
  return problems;
}

function writeConflicts(nodes: readonly CriterionNode[]): readonly AuditProblem[] {
  const owners = new Map<string, string[]>();
  for (const node of nodes) {
    for (const path of node.writes ?? []) {
      const list = owners.get(path) ?? [];
      list.push(node.id);
      owners.set(path, list);
    }
  }
  const problems: AuditProblem[] = [];
  for (const [path, ids] of owners) {
    if (ids.length < 2) continue;
    const ordered = ids.every((a) => ids.every((b) => a === b || reaches(nodes, a, b) || reaches(nodes, b, a)));
    if (!ordered) {
      problems.push({ kind: "write-conflict", detail: `${ids.join(" and ")} both write "${path}" with no ordering edge between them` });
    }
  }
  return problems;
}

function reaches(nodes: readonly CriterionNode[], from: string, to: string): boolean {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const stack = [...(byId.get(from)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === to) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(byId.get(id)?.dependsOn ?? []));
  }
  return false;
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
  const path = graphPath(workDir);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ items: graph.items, nodes: graph.nodes, changes: graph.changes }, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}
