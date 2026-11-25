import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { readFileSync } from "node:fs";
import { arr, bool, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { PROGRESS_STATUSES, readGraph, readProgress, serialized, writeGraph, writeProgress, type CriterionNode, type GraphValue, type Progress } from "@pivot/extension-api";
import { audit } from "./graph.ts";
import { carryProgress } from "./progress.ts";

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
  scope: opt(str({ description: "What this node may touch and what is out of scope: a hard boundary for whoever builds it" })),
  assumption: opt(str({ description: "An assumption made because the person could not answer; the report names it" })),
});

export const graphParameters = obj({
  action: oneOf(["plan", "status", "update"] as const, {
    description: "plan: write the whole work plan and audit it. status: read the plan and each node's progress. update: record progress on one node",
  }),
  items: opt(arr(itemSchema, { description: "plan only: the full item list" })),
  nodes: opt(arr(nodeSchema, { description: "plan only: the full node list" })),
  reason: opt(str({ description: "plan only: why the criteria change. Required when a graph already exists" })),
  node: opt(str({ description: "update only: the id of the node" })),
  status: opt(oneOf(PROGRESS_STATUSES, { description: "update only: pending, in_progress, claimed (you say it is done; the reviewer judges) or failed" })),
  artifact: opt(str({ description: "update only: the path or command that shows the work" })),
  note: opt(str({ description: "update only: a short note for the coordinator or the person" })),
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
    ...(value.scope === undefined ? {} : { scope: value.scope }),
    ...(value.assumption === undefined ? {} : { assumption: value.assumption }),
  };
}

export function describeGraph(graph: GraphValue, progress: Progress = {}): string {
  if (graph.items.length === 0) return "The graph is empty. Call `graph` with action \"plan\", the items and the nodes first.";
  const lines = [
    `${graph.items.length} item(s), ${graph.nodes.length} node(s).`,
    "Items:",
    ...graph.items.map((item) => `- ${item.id}: ${item.text}`),
    "Nodes:",
    ...graph.nodes.map((node) => {
      const after = (node.dependsOn ?? []).length === 0 ? "" : `; after ${(node.dependsOn ?? []).join(", ")}`;
      const assumption = node.assumption === undefined ? "" : `; assumes: ${node.assumption}`;
      const scope = node.scope === undefined ? "" : `\n  scope: ${node.scope}`;
      const latest = progress[node.id];
      const state = latest === undefined ? "pending" : `${latest.status}${latest.artifact === undefined ? "" : `, artifact: ${latest.artifact}`}${latest.note === undefined ? "" : `, note: ${latest.note}`}`;
      return `- ${node.id}: serves ${node.serves.join(", ")}${after}${assumption}\n  scenario: ${node.scenario}${scope}\n  pass: ${node.passCondition}\n  evidence: ${node.expectedEvidence}\n  progress (a claim, not a verdict): ${state}`;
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
      "Keep the work plan for this ticket: numbered items (what the person asked for) and nodes (each a unit of work and a",
      "criterion: the items it serves, a scenario, a pass condition, the expected evidence, the nodes it depends on, and",
      "optionally a scope that bounds what it may touch). Write the whole plan with action \"plan\"; the audit refuses",
      "duplicate ids, a missing dependency, a cycle, two nodes writing one path without an ordering edge, an empty scenario,",
      "pass condition or evidence, and an item no node serves. Once a graph exists, a new \"plan\" needs a `reason`, which is",
      "recorded as a change; nodes whose definition did not change keep their progress, changed nodes and the nodes after",
      "them go back to pending. \"update\" records progress on one node (pending, in_progress, claimed or failed, with an",
      "optional artifact and note; one left out keeps its earlier value) in `.pivot/progress.json`, outside the graph. Read everything with \"status\". A claimed",
      "node is your claim, not a result: nothing here records completion, and the reviewer judges each criterion.",
    ].join(" "),
    parameters: graphParameters,
    replay: "unsafe",
    async execute(args, api) {
      const workDir = workDirOf(api as unknown as { env?: { cwd: string } });
      if (workDir === undefined) return refuse("This conversation has no working directory, so it has no graph.");
      return serialized(workDir, () => apply(args, workDir));
    },
  });
}

async function apply(args: GraphArgs, workDir: string) {
  const read = await readGraph(workDir);
  if (read.kind === "unreadable") {
    return refuse("The graph file is not a criteria graph this tool can read; nothing was written. Fix or remove `.pivot/graph.json` first.");
  }
  const current = read.kind === "graph" ? read.graph : undefined;
  const progressRead = await readProgress(workDir);
  if (progressRead.kind === "unreadable") {
    return refuse("The progress file is not one this tool can read; nothing was written. Fix or remove `.pivot/progress.json` first.");
  }
  const progress = progressRead.progress;

  if (args.action === "status") {
    const text = describeGraph(current ?? { items: [], nodes: [], changes: [] }, progress);
    return { output: [{ type: "text" as const, text }], structuredOutput: { ok: true, text } };
  }

  if (args.action === "update") {
    if (current === undefined) return refuse("There is no graph to update progress on. Call `graph` with action \"plan\" first.");
    if (args.node === undefined || args.status === undefined) return refuse("update needs `node` and `status`: nothing was written.");
    if (!current.nodes.some((node) => node.id === args.node)) {
      return refuse(`There is no node "${args.node}". The nodes are: ${current.nodes.map((node) => node.id).join(", ")}. Nothing was written.`);
    }
    const earlier = progress[args.node];
    const artifact = args.artifact ?? earlier?.artifact;
    const note = args.note ?? earlier?.note;
    const entry = { status: args.status, ...(artifact === undefined ? {} : { artifact }), ...(note === undefined ? {} : { note }) };
    const updated = { ...progress, [args.node]: entry };
    await writeProgress(workDir, updated);
    const text = `Recorded ${args.node}: ${args.status}. This is a claim; the reviewer judges the criterion.`;
    return { output: [{ type: "text" as const, text }], structuredOutput: { ok: true, text } };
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
  const carried = current === undefined ? progress : carryProgress(current.nodes, draft.nodes, progress);
  if (current !== undefined) await writeProgress(workDir, carried);
  const text = `Plan written.\n${describeGraph(next, carried)}`;
  return { output: [{ type: "text" as const, text }], structuredOutput: { ok: true, text } };
}

export const dagSettings = obj({
  graphSections: opt(bool({ description: "Add the section that tells the coordinator how to plan criteria. Default true; false leaves the tool and drops only the prompt text." })),
});
export type DagSettings = Static<typeof dagSettings>;

export const DAG_SECTION = readFileSync(new URL("../prompts/planning.md", import.meta.url), "utf8").trim();
export const DAG_SECTION_KEY = "dag-planning";
