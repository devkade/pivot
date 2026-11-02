// F5: the lane is still RUNNING when it claims (claim_done + a slow tool in one round => no terminate). Old finish tombstoned a running lane
// and the tool executed after the terminal commit. Fix: a claim is verifiable only when the lane is quiet; the decision commit re-guards.
import { boot, hand, hooks, until, sleep, ctx, call, answer, lastText, ev, note, readFacts, viewJob } from "./gw.ts";
const { h, lead } = await boot((req: any) => { const t = lastText(req).text;
  if (t.includes("HANDOFF")) return call([["claim_done", { text: "v1" }], ["work", { ms: 700, tag: "post-claim side effect" }]]);   // claim + slow tool, same round
  if (t.includes("JOB_DONE")) return answer("Done!");
  return answer("ok"); });
const id = await hand(lead, "k1");
let lane: any;
const seen = new Set<string>();
const sampler = (async () => { while (true) { const t: any = await h.getTask(id, ctx); lane = t?.state?.checkpoint?.lane ?? lane;
  if (lane) { const f = await readFacts(h, lane); const v = viewJob({ busy: f.busy, ents: f.ents, outcome: t.state.outcome?.status }); if (!seen.has(v)) { seen.add(v); note(`state -> ${v} (lane busy=${f.busy})`); } }
  if (t.state.status === "terminal") return; await sleep(10); } })();
await until(async () => ((await h.getTask(id, ctx)) as any).state.status === "terminal", 8000); await sampler;
note("(terminal observed)");
await sleep(1200);
console.log(ev.join("\n"));
const f = await readFacts(h, lane);
const iTool = ev.findIndex((s) => s.includes("work(")), iTerm = ev.findIndex((s) => s.includes("job terminal"));
console.log(`RESULT: lane tool executed ${iTool >= 0 && iTool < iTerm ? "BEFORE" : "AFTER"} the job's terminal commit; lane busy at end=${f.busy}; tool executions after terminal=${ev.slice(iTerm + 1).filter((s) => s.includes("work(")).length}`);
process.exit(0);
