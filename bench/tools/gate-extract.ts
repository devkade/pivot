// Per trial of a job, in order: every `review` call of the item's Executor (verdict, criteria met/missed/unproven as the
// review result prints them, "Review changed the work", duration), every `verdict` call of its reviewers (verdict,
// criteria results as submitted, accepted or the refusal text), and every `report` call (state, accepted or refused
// with the reason). Pass/fail with missed or unproven criteria are counted per accepted verdict.
// usage: node gate-extract.ts <job dir> [...]
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const out: any[] = [];
for (const job of process.argv.slice(2)) {
  for (const trial of readdirSync(job).sort()) {
    const db = join(job, trial, "agent/pivot/pivot.sqlite");
    if (!existsSync(db)) continue;
    const d = new DatabaseSync(db, { readOnly: true });
    const rows = d.prepare("select conversation_id c, record r from entries order by id").all() as any[];
    const convs = d.prepare("select id, owner_conversation_id o from conversations").all() as any[];
    const main = convs.find((c: any) => c.o === null)?.id;
    const execs = new Set(convs.filter((c: any) => c.o === main).map((c: any) => c.id));
    const children = new Set(convs.filter((c: any) => execs.has(c.o)).map((c: any) => c.id));
    const calls = new Map<string, any>();
    const events: any[] = [];
    for (const row of rows) {
      const m = JSON.parse(row.r).model?.[0];
      if (!m || !(execs.has(row.c) || children.has(row.c))) continue;
      if (m.role === "assistant") {
        for (const p of m.content ?? []) if (p.type === "toolCall") calls.set(p.id, p);
        continue;
      }
      if (m.role !== "toolResult") continue;
      const text = (m.content ?? []).map((p: any) => p.text ?? "").join("");
      const args = calls.get(m.toolCallId)?.arguments ?? {};
      if (m.toolName === "review" && execs.has(row.c)) {
        const crit = { met: 0, missed: 0, unproven: 0 };
        const open: string[] = [];
        for (const line of text.split("\n")) {
          const x = /^([A-Z]*\d+): (met|missed|unproven)\b/.exec(line);
          if (x) { (crit as any)[x[2]!]++; if (x[2] !== "met") open.push(`${x[1]} ${x[2]}`); }
        }
        events.push({ kind: "review", conv: row.c, head: text.split("\n")[0].split(" ").slice(0, 2).join(" "), crit, open, changed: text.includes("Review changed the work"), durationMs: m.details?.durationMs ?? null, reviewer: m.details?.conversationId ?? null, error: !!m.isError, text: text.slice(0, 4000) });
      } else if (m.toolName === "verdict" && children.has(row.c)) {
        const crit = { met: 0, missed: 0, unproven: 0 };
        const open: string[] = [];
        for (const c of args.criteria ?? []) { (crit as any)[c.result] = ((crit as any)[c.result] ?? 0) + 1; if (c.result !== "met") open.push(`${c.id} ${c.result}`); }
        // An accepted verdict echoes "verdict {…}"; isError is set on some accepted ones (tutanota R), so it is not used.
        const refused = !text.startsWith("verdict {");
        events.push({ kind: "verdict", conv: row.c, verdict: args.verdict, crit, open, defects: (args.findings ?? []).filter((f: any) => f.command && f.output).length, findings: (args.findings ?? []).length, refused, result: text.slice(0, 600) });
      } else if (m.toolName === "report" && execs.has(row.c)) {
        events.push({ kind: "report", conv: row.c, state: args.state, result: text.slice(0, 400), refused: /refused/.test(text) || !!m.isError });
      }
    }
    const verdicts = events.filter((e) => e.kind === "verdict");
    const accepted = verdicts.filter((e) => !e.refused);
    out.push({
      job: job.split("/").pop(), trial, events,
      summary: {
        reviews: events.filter((e) => e.kind === "review").length,
        verdictCalls: verdicts.length, verdictRefused: verdicts.filter((e) => e.refused).length,
        passWithOpen: accepted.filter((e) => e.verdict === "pass" && e.open.length > 0).length,
        reportRefused: events.filter((e) => e.kind === "report" && e.refused).map((e) => e.result.split("\n")[0]),
      },
    });
  }
}
console.log(JSON.stringify(out, null, 1));
