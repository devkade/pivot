import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { readFileSync } from "node:fs";
import { arr, bool, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { audit, readGraph, writeGraph, type CriterionNode, type GraphValue } from "./graph.ts";

const itemSchema = obj({
  id: str({ description: "A short stable id, unique among items: `1`, `2`, `3`" }),
  text: str({ description: "One thing the person asked for, in their words" }),
});

const nodeSchema = obj({
  id: str({ description: "A short stable id, unique among nodes: `schema`, `api`, `ui`" }),
  serves: arr(str({ minLength: 1 }), { description: "Ids of the items this node is a criterion for; at least one" }),
  scenario: str({ description: "The input and what must be observable" }),
  passCondition: str({ description: "A condition that can fail" }),
  expectedEvidence: str({ description: "The evidence that will show it, and where" }),
  dependsOn: opt(arr(str({ minLength: 1 }), { description: "Node ids this one depends on. Ordering only: it carries no context between nodes" })),
  writes: opt(arr(str({ minLength: 1 }), { description: "Paths this node writes, relative to the work directory. Two nodes claiming one path need an ordering edge" })),
  assumption: opt(str({ description: "An assumption made because the person could not answer; the report names it" })),
});

export const graphParameters = obj({
  action: oneOf(["plan", "status"] as const, {
    description: "plan: write the whole criteria graph and audit it. status: read the graph",
  }),
  items: opt(arr(itemSchema, { description: "plan only: the full item list" })),
  nodes: opt(arr(nodeSchema, { description: "plan only: the full node list" })),
  reason: opt(str({ description: "plan only: why the criteria change. Required when a graph already exists" })),
});
export type GraphArgs = Static<typeof graphParameters>;

function asNode(value: Static<typeof nodeSchema>): CriterionNode {
  return {
    id: value.id,
    serves: value.serves,
    scenario: value.scenario,
    passCondition: value.passCondition,
    expectedEvidence: value.expectedEvidence,
    dependsOn: value.dependsOn ?? [],
    writes: value.writes ?? [],
    ...(value.assumption === undefined ? {} : { assumption: value.assumption }),
  };
}

export function describeGraph(graph: GraphValue): string {
  if (graph.items.length === 0) return "The graph is empty. Call `graph` with action \"plan\", the items and the nodes first.";
  const lines = [
    `${graph.items.length} item(s), ${graph.nodes.length} node(s).`,
    "Items:",
    ...graph.items.map((item) => `- ${item.id}: ${item.text}`),
    "Nodes:",
    ...graph.nodes.map((node) => {
      const after = (node.dependsOn ?? []).length === 0 ? "" : `; after ${(node.dependsOn ?? []).join(", ")}`;
      const assumption = node.assumption === undefined ? "" : `; assumes: ${node.assumption}`;
      return `- ${node.id}: serves ${node.serves.join(", ")}${after}${assumption}\n  scenario: ${node.scenario}\n  pass: ${node.passCondition}\n  evidence: ${node.expectedEvidence}`;
    }),
  ];
  if (graph.changes.length > 0) lines.push("Changes:", ...graph.changes.map((change, index) => `${index + 1}. ${change.reason}`));
  return lines.join("\n");
}

function refuse(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}

export function graphTool(workDirOf: (api: { env?: { cwd: string } }) => string | undefined): ToolRegistration {
  return defineTool({
    name: "graph",
    description: [
      "Keep the criteria for this ticket: numbered items (what the person asked for) and nodes (each a criterion: the",
      "items it serves, a scenario, a pass condition, the expected evidence, the nodes it depends on). Write the whole",
      "graph with action \"plan\"; the audit refuses duplicate ids, a missing dependency, a cycle, two nodes writing one",
      "path without an ordering edge, an empty scenario, pass condition or evidence, and an item no node serves. Once a",
      "graph exists, a new \"plan\" needs a `reason`, which is recorded as a change. Read it with \"status\". Nothing here",
      "records completion; the reviewer judges each criterion.",
    ].join(" "),
    parameters: graphParameters,
    replay: "unsafe",
    async execute(args, api) {
      const workDir = workDirOf(api as unknown as { env?: { cwd: string } });
      if (workDir === undefined) return refuse("This conversation has no working directory, so it has no graph.");
      const read = await readGraph(workDir);
      if (read.kind === "unreadable") {
        return refuse("The graph file is not a criteria graph this tool can read; nothing was written. Fix or remove `.pivot/graph.json` first.");
      }
      const current = read.kind === "graph" ? read.graph : undefined;

      if (args.action === "status") {
        const text = describeGraph(current ?? { items: [], nodes: [], changes: [] });
        return { output: [{ type: "text", text }], structuredOutput: { ok: true, text } };
      }

      if (args.items === undefined || args.items.length === 0 || args.nodes === undefined || args.nodes.length === 0) {
        return refuse("plan needs the whole items list and the whole nodes list: nothing was written.");
      }
      const reason = args.reason?.trim() ?? "";
      if (current !== undefined && reason === "") {
        return refuse("A graph already exists. Changing criteria needs a `reason`: nothing was written.");
      }
      const draft = { items: args.items.map((item) => ({ id: item.id, text: item.text })), nodes: args.nodes.map(asNode) };
      const problems = audit(draft);
      if (problems.length > 0) {
        return refuse([`The plan was not written. Fix these and call plan again:`, ...problems.map((problem) => `- ${problem.detail}`)].join("\n"));
      }
      const changes = current === undefined ? [] : [...current.changes, { reason }];
      const next: GraphValue = { ...draft, changes };
      await writeGraph(workDir, next);
      const text = `Plan written.\n${describeGraph(next)}`;
      return { output: [{ type: "text", text }], structuredOutput: { ok: true, text } };
    },
  });
}

export const dagSettings = obj({
  graphSections: opt(bool({ description: "Add the section that tells the coordinator how to plan criteria. Default true; false leaves the tool and drops only the prompt text." })),
  gate: opt(bool({ description: "Wrap `report` so a ready claim is refused when the ticket's graph is unreadable or leaves an item without a node. Default true; false leaves the graph advisory." })),
});
export type DagSettings = Static<typeof dagSettings>;

export const DAG_SECTION = readFileSync(new URL("../prompts/planning.md", import.meta.url), "utf8").trim();
export const DAG_SECTION_KEY = "dag-planning";
