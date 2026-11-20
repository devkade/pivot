import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { audit, blockedBy, mergeDefinitions, readGraph, readGraphText, readyNodes, writeGraph, type GraphNode, type GraphValue, type NodeStatus } from "./graph.ts";

const nodeSchema = obj({
  id: str({ description: "A short stable id, unique in the graph: `schema`, `api`, `ui`" }),
  task: str({ description: "The brief for the child that builds it. Self-contained: what to do, which files to read and write, what done looks like" }),
  dependsOn: opt(arr(str({ minLength: 1 }), { description: "Node ids that must be verified first. Ordering only: it carries no context between nodes" })),
  writes: opt(arr(str({ minLength: 1 }), { description: "Paths this node writes, relative to the work directory. Two nodes claiming one path need an ordering edge" })),
  verify: str({ description: "The command that decides this node is done. A child returning is not completion; this passing is" }),
});

export const graphParameters = obj({
  action: oneOf(["plan", "status", "record"] as const, {
    description: "plan: replace the node definitions and audit them. status: read the graph and say which nodes are ready. record: write one node's outcome",
  }),
  nodes: opt(arr(nodeSchema, { description: "plan only: the full node list. A definition that did not change keeps its state; a changed one and everything downstream start over" })),
  node: opt(str({ description: "record only: the node id" })),
  status: opt(oneOf(["verified", "failed"] as const, { description: "record only: what the node's verify command said" })),
  failure: opt(str({ description: "record only: what the verify command printed when it failed, so a blocked node can name it without re-running" })),
  replace: opt(bool({ description: "record only: spend this node's one replacement, so the next attempt is its last" })),
});
export type GraphArgs = Static<typeof graphParameters>;

function asNode(value: Static<typeof nodeSchema>): GraphNode {
  return {
    id: value.id,
    task: value.task,
    dependsOn: value.dependsOn ?? [],
    writes: value.writes ?? [],
    verify: value.verify,
  };
}

export function describeGraph(graph: GraphValue): string {
  if (graph.nodes.length === 0) return "The graph is empty. Call `graph` with action \"plan\" and the node list first.";
  const ready = new Set(readyNodes(graph).map((node) => node.id));
  const lines = graph.nodes.map((node) => {
    const mark = node.status === "verified" ? "verified" : node.status === "blocked" ? "blocked" : ready.has(node.id) ? "ready" : node.status;
    const attempts = ` (attempt ${node.attempts + 1})`;
    const failure = node.lastFailure === undefined ? "" : ` — last failure: ${node.lastFailure.split("\n")[0]}`;
    const blocked = node.status === "blocked" ? `; holds: ${blockedBy(graph, node.id).join(", ") || "nothing"}` : "";
    return `- ${node.id}: ${mark}${attempts}${blocked}${failure}`;
  });
  const readyIds = [...ready];
  return [
    `${graph.nodes.length} node(s); ${readyIds.length === 0 ? "nothing is ready" : `ready now: ${readyIds.join(", ")}`}.`,
    ...lines,
  ].join("\n");
}

export function graphTool(workDirOf: (api: { env?: { cwd: string } }) => string | undefined): ToolRegistration {
  return defineTool({
    name: "graph",
    description: [
      "Keep the plan for this ticket as a graph of nodes, each built by a child of its own and each done only when its",
      "verify command passes. Write the whole plan with action \"plan\" before dispatching anything; the audit refuses a",
      "plan with duplicate ids, a missing dependency, a cycle, two nodes writing one path without an ordering edge, or a",
      "node with no verify command. Read it with \"status\" to see what is ready, and record each node's outcome with",
      "\"record\" after its verify command has run.",
    ].join(" "),
    parameters: graphParameters,
    replay: "unsafe",
    async execute(args, api) {
      const workDir = workDirOf(api as unknown as { env?: { cwd: string } });
      if (workDir === undefined) {
        return { output: [{ type: "text", text: "This conversation has no working directory, so it has no graph." }], isError: true };
      }
      let text: string | undefined;
      try {
        text = await readGraphText(workDir);
      } catch (error) {
        return { output: [{ type: "text", text: `The graph file cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"}); nothing was written.` }], isError: true };
      }
      if (text !== undefined && !parsesToNodes(text)) {
        return {
          output: [{ type: "text", text: "The graph file is not a plan this tool can read; nothing was written. Fix or remove `.pivot/graph.json` first." }],
          isError: true,
        };
      }
      const graph = await readGraph(workDir);
      if (args.action === "plan") {
        if (args.nodes === undefined || args.nodes.length === 0) {
          return { output: [{ type: "text", text: "plan needs the node list: nothing was written." }], isError: true };
        }
        const definitions = args.nodes.map(asNode);
        const problems = audit(definitions);
        if (problems.length > 0) {
          return {
            output: [
              {
                type: "text",
                text: [`The plan was not written. Fix these and call plan again:`, ...problems.map((problem) => `- ${problem.detail}`)].join("\n"),
              },
            ],
            isError: true,
          };
        }
        const next = mergeDefinitions(graph, definitions);
        await writeGraph(workDir, next);
        return { output: [{ type: "text", text: `Plan written.\n${describeGraph(next)}` }], structuredOutput: { ok: true, text: describeGraph(next) } };
      }

      if (args.action === "status") {
        return { output: [{ type: "text", text: describeGraph(graph) }], structuredOutput: { ok: true, text: describeGraph(graph) } };
      }

      if (args.node === undefined || args.status === undefined) {
        return { output: [{ type: "text", text: "record needs a node id and a status." }], isError: true };
      }
      const index = graph.nodes.findIndex((node) => node.id === args.node);
      if (index === -1) {
        return { output: [{ type: "text", text: `No node "${args.node}" in the graph. Call status to see them.` }], isError: true };
      }
      const current = graph.nodes[index]!;
      const status: NodeStatus = args.status;
      if (status === "verified") {
        const verified = new Set(graph.nodes.filter((node) => node.status === "verified").map((node) => node.id));
        const unmet = current.dependsOn.filter((dependency) => !verified.has(dependency));
        if (unmet.length > 0) {
          return {
            output: [{ type: "text", text: `"${current.id}" cannot be verified while ${unmet.join(", ")} ${unmet.length === 1 ? "is" : "are"} not: record those first.` }],
            isError: true,
          };
        }
      }
      if (current.status === "blocked" && status === "verified") {
        return { output: [{ type: "text", text: `"${current.id}" is blocked after its replacement. Re-plan it (action "plan") if it should be attempted again.` }], isError: true };
      }
      const attempts = args.replace === true ? current.attempts + 1 : current.attempts;
      const exhausted = status === "failed" && attempts >= 1;
      const updated = {
        ...current,
        status: exhausted ? ("blocked" as NodeStatus) : status,
        attempts,
        ...(status === "verified" ? { lastFailure: undefined } : args.failure === undefined ? {} : { lastFailure: args.failure }),
      };
      const nodes = [...graph.nodes];
      nodes[index] = updated;
      const next: GraphValue = { nodes };
      await writeGraph(workDir, next);
      const tail =
        status === "failed"
          ? exhausted
            ? `\n"${current.id}" is blocked after its replacement; only its descendants wait: ${blockedBy(next, current.id).join(", ") || "none"}.`
            : `\n"${current.id}" failed; one replacement is left. Call record again with replace: true for that attempt.`
          : "";
      return { output: [{ type: "text", text: `${describeGraph(next)}${tail}` }], structuredOutput: { ok: true, text: `${describeGraph(next)}${tail}` } };
    },
  });
}

export const dagSettings = obj({
  graphSections: opt(bool({ description: "Add the section that tells the coordinator how to plan a graph. Default true; false leaves the tool and drops only the prompt text." })),
  gate: opt(bool({ description: "Wrap `report` so a claim needs every node of the ticket's graph verified. Default true; false leaves the graph advisory." })),
});
export type DagSettings = Static<typeof dagSettings>;

export const DAG_SECTION = [
  "Large work: plan it as a graph with the `graph` tool before building anything.",
  "Each node is a brief that stands alone, named in the graph, with a `verify` command that decides it is done.",
  "A node's child returning is not completion; only its verify command passing is.",
  "A node's brief must name the files it reads from its upstream nodes and the files it writes; an edge orders work but carries no context.",
  "Start only what `graph` reports as ready, and record each node's outcome after its verify command has run.",
  "A node gets one replacement. After that it is blocked, which holds only its descendants; unrelated branches keep going.",
  "When every node is verified, judge the whole brief with the reviewer role before reporting ready: every node passing is not the graph succeeding.",
].join("\n");

export const DAG_SECTION_KEY = "dag-planning";

function parsesToNodes(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as { nodes?: unknown };
    return Array.isArray(parsed.nodes);
  } catch {
    return false;
  }
}
