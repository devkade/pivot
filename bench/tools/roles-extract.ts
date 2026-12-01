// Per trial of a job: review calls and verdicts, delegate children by subagent, the last written criteria graph,
// and agent-dag's conditionOf (copied from extensions/agent-dag/test/distinguish.test.ts, using the real audit).
// usage: node roles-extract.ts <worktree> <job dir> [...]
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [worktree, ...jobs] = process.argv.slice(2);
const { audit } = await import(join(worktree, "extensions/agent-dag/src/graph.ts"));

function conditionOf(run: { reviewCalls: number; builderChildren: number; graph: any }) {
  if (run.reviewCalls === 0) return "baseline";
  const { graph } = run;
  const covered = graph !== undefined && graph.nodes.length > 0 && audit(graph).every((p: any) => p.kind !== "uncovered" && p.kind !== "empty");
  return covered && run.builderChildren > 0 ? "graph" : "reviewed";
}

const out: any[] = [];
for (const job of jobs) {
  for (const trial of readdirSync(job)) {
    const db = join(job, trial, "agent/pivot/pivot.sqlite");
    if (!existsSync(db)) continue;
    const d = new DatabaseSync(db, { readOnly: true });
    const rows = d.prepare("select conversation_id c, record r from entries order by id").all() as any[];
    const convs = d.prepare("select id, owner_conversation_id o from conversations").all() as any[];
    const owner = new Map(convs.map((c: any) => [c.id, c.o]));
    const main = convs.find((c: any) => c.o === null)?.id;
    const execs = new Set(convs.filter((c: any) => c.o === main).map((c: any) => c.id));
    const reviews: string[] = [];
    const children: Record<string, number> = {};
    let graph: any;
    let graphPlans = 0, graphRefused = 0;
    const pendingArgs = new Map<string, any>();
    const toolCounts: Record<string, number> = {};
    for (const row of rows) {
      const rec = JSON.parse(row.r);
      if (!execs.has(row.c)) continue;
      const m = rec.model?.[0];
      if (!m) continue;
      if (m.role === "assistant") {
        for (const p of m.content ?? []) if (p.type === "toolCall") { pendingArgs.set(p.id, p); toolCounts[p.name] = (toolCounts[p.name] ?? 0) + 1; }
      } else if (m.role === "toolResult") {
        const text = (m.content ?? []).map((p: any) => p.text ?? "").join("");
        if (m.toolName === "review") reviews.push(text.split("\n")[0].split(" ").slice(0, 2).join(" "));
        if (m.toolName === "delegate") {
          const name = pendingArgs.get(m.toolCallId)?.arguments?.subagent ?? "?";
          if (!m.isError) children[name] = (children[name] ?? 0) + 1;
        }
        if (m.toolName === "graph") {
          const call = pendingArgs.get(m.toolCallId);
          if (call?.arguments?.action === "plan") {
            if (text.startsWith("Plan written.")) { graphPlans++; graph = { items: call.arguments.items, nodes: call.arguments.nodes.map((n: any) => ({ dependsOn: [], ...n })), changes: [] }; }
            else graphRefused++;
          }
        }
      }
    }
    const nonExecChildren = convs.filter((c: any) => execs.has(c.o)).length;
    const builderChildren = Object.entries(children).filter(([k]) => k !== "reviewer").reduce((a, [, v]) => a + v, 0);
    const problems = graph ? audit(graph).map((p: any) => p.kind) : [];
    out.push({
      job: job.split("/").pop(), trial,
      reviewCalls: reviews.length, reviews, childConversations: nonExecChildren, delegated: children, builderChildren,
      graphPlans, graphRefused, graphItems: graph?.items.length ?? 0, graphNodes: graph?.nodes.length ?? 0,
      covered: graph ? !problems.includes("uncovered") && !problems.includes("empty") : null, auditProblems: problems,
      condition: conditionOf({ reviewCalls: reviews.length, builderChildren, graph }), tools: toolCounts,
    });
  }
}
console.log(JSON.stringify(out, null, 1));
