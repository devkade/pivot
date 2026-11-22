import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GRAPH_FILE } from "@pivot/extension-api";

export type NodeStatus = "pending" | "running" | "verified" | "failed" | "blocked";

export type GraphNode = {
  readonly id: string;
  readonly task: string;
  readonly dependsOn: readonly string[];
  readonly writes: readonly string[];
  readonly verify: string;
};

export type NodeState = GraphNode & {
  status: NodeStatus;
  attempts: number;
  lastFailure?: string;
};

export type GraphValue = {
  readonly nodes: readonly NodeState[];
};

export const EMPTY_GRAPH: GraphValue = { nodes: [] };

export function graphPath(workDir: string): string {
  return join(workDir, GRAPH_FILE);
}

export type AuditProblem = { readonly kind: "duplicate" | "missing" | "cycle" | "write-conflict" | "no-verify" | "empty" | "empty-id"; readonly detail: string };

export function audit(nodes: readonly GraphNode[]): readonly AuditProblem[] {
  const problems: AuditProblem[] = [];
  if (nodes.length === 0) return [{ kind: "empty", detail: "the graph has no nodes" }];

  const seen = new Map<string, number>();
  for (const node of nodes) seen.set(node.id, (seen.get(node.id) ?? 0) + 1);
  for (const [id, count] of seen) {
    if (count > 1) problems.push({ kind: "duplicate", detail: `node id "${id}" appears ${count} times` });
  }
  for (const node of nodes) {
    if (node.id.trim() === "") problems.push({ kind: "empty-id", detail: "a node has an empty id" });
    if (node.verify.trim() === "") problems.push({ kind: "no-verify", detail: `node "${node.id}" has no verify command, so nothing decides it is done` });
    for (const dependency of node.dependsOn) {
      if (!seen.has(dependency)) problems.push({ kind: "missing", detail: `node "${node.id}" depends on "${dependency}", which is not in the graph` });
    }
  }

  problems.push(...cycles(nodes));
  problems.push(...writeConflicts(nodes));
  return problems;
}

function cycles(nodes: readonly GraphNode[]): readonly AuditProblem[] {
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

function writeConflicts(nodes: readonly GraphNode[]): readonly AuditProblem[] {
  const owners = new Map<string, string[]>();
  for (const node of nodes) {
    for (const path of node.writes) {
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

export function reaches(nodes: readonly GraphNode[], from: string, to: string): boolean {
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

export function readyNodes(graph: GraphValue): readonly NodeState[] {
  const verified = new Set(graph.nodes.filter((node) => node.status === "verified").map((node) => node.id));
  return graph.nodes.filter((node) => node.status === "pending" && node.dependsOn.every((id) => verified.has(id)));
}

export function blockedBy(graph: GraphValue, failedId: string): readonly string[] {
  return graph.nodes.filter((node) => node.id !== failedId && reaches(graph.nodes, node.id, failedId)).map((node) => node.id);
}

export async function readGraph(workDir: string): Promise<GraphValue> {
  const raw = await readGraphText(workDir);
  if (raw === undefined) return { nodes: [] };
  try {
    const parsed = JSON.parse(raw) as { nodes?: unknown };
    if (!Array.isArray(parsed.nodes)) return { nodes: [] };
    const nodes: NodeState[] = [];
    for (const candidate of parsed.nodes) {
      const node = parseNode(candidate);
      if (node !== undefined) nodes.push(node);
    }
    return { nodes };
  } catch {
    return { nodes: [] };
  }
}

export async function readGraphText(workDir: string): Promise<string | undefined> {
  try {
    return await readFile(graphPath(workDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parseNode(value: unknown): NodeState | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const node = value as Record<string, unknown>;
  if (typeof node.id !== "string" || typeof node.task !== "string" || typeof node.verify !== "string") return undefined;
  const strings = (list: unknown): string[] => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
  const status: NodeStatus =
    node.status === "running" || node.status === "verified" || node.status === "failed" || node.status === "blocked" ? node.status : "pending";
  return {
    id: node.id,
    task: node.task,
    dependsOn: strings(node.dependsOn),
    writes: strings(node.writes),
    verify: node.verify,
    status,
    attempts: typeof node.attempts === "number" && Number.isSafeInteger(node.attempts) && node.attempts >= 0 ? node.attempts : 0,
    ...(typeof node.lastFailure === "string" ? { lastFailure: node.lastFailure } : {}),
  };
}

export async function writeGraph(workDir: string, graph: GraphValue): Promise<void> {
  const path = graphPath(workDir);
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ nodes: graph.nodes }, null, 2)}\n`, "utf8");
  await rename(temporary, path);
}

export function mergeDefinitions(current: GraphValue, definitions: readonly GraphNode[]): GraphValue {
  const before = new Map(current.nodes.map((node) => [node.id, node]));
  const changed = new Set<string>();
  const nodes: NodeState[] = definitions.map((definition) => {
    const existing = before.get(definition.id);
    if (existing !== undefined && sameDefinition(existing, definition)) return existing;
    if (existing !== undefined) changed.add(definition.id);
    return { ...definition, status: "pending", attempts: 0 };
  });
  if (changed.size > 0) {
    for (const node of nodes) {
      if (node.status === "pending") continue;
      if ([...changed].some((id) => reaches(definitions, node.id, id)) && !changed.has(node.id)) {
        const index = nodes.findIndex((candidate) => candidate.id === node.id);
        if (index !== -1) {
          const { lastFailure: _dropped, ...rest } = node;
          nodes[index] = { ...rest, status: "pending", attempts: 0 };
        }
      }
    }
  }
  return { nodes };
}

function sameDefinition(a: GraphNode, b: GraphNode): boolean {
  return (
    a.task === b.task &&
    a.verify === b.verify &&
    a.dependsOn.length === b.dependsOn.length &&
    a.dependsOn.every((id, index) => id === b.dependsOn[index]) &&
    a.writes.length === b.writes.length &&
    a.writes.every((path, index) => path === b.writes[index])
  );
}
