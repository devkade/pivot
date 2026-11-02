// Probe D: revise delivered to the lane after it claimed, before the job's finish commit. Lane starts a new run; job finishes+tombstones.
// Does the "completed" job still have a live lane run that keeps working / writing gw.* entries after terminal?
import { boot, hand, hooks, until, sleep, ctx, call, answer, readFacts, opts } from "./proto.ts";
let calls = 0;
const { h, lead } = await boot((req: any) => {
  calls++;
  const last = JSON.stringify(req.messages.at(-1));
  if (last.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (last.includes("REVISE")) return call([["work", { ms: 600 }]]);
  if (req.messages.at(-1).role === "toolResult") return call([["claim_done", { text: "v2 (after revise)" }]]);
  return answer("ok");
});
let jobId: any, lane: any;
hooks.beforeVerify = async () => {
  const t: any = await h.getTask(jobId, ctx); lane = t.state.checkpoint.lane;
  const conv = (await h.conversation(lane, ctx))!;
  await conv.submit({ type: "input", content: "REVISE: also do X", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: { patch: {} } } } as any, ctx);
  await sleep(100);
};
jobId = await hand(lead, "k1");
await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 6000);
const t: any = await h.getTask(jobId, ctx);
const f1 = await readFacts(h, lane);
console.log(`at terminal: job=${JSON.stringify(t.state.outcome)} lane.live=${f1.live} lane gw entries=${f1.ents.map((e) => e.kind).join(",")} modelCalls=${calls}`);
await sleep(1500);
const f2 = await readFacts(h, lane);
console.log(`1.5s later: lane.live=${f2.live} lane gw entries=${f2.ents.map((e) => e.kind).join(",")} modelCalls=${calls}`);
console.log('lane transcript:', f2.all.map((e: any) => e.kind + (e.data?.text ? '('+e.data.text+')' : '')).join(' | '));
const ents = (await lead.entries({}, 100, undefined, ctx)).items.filter((e: any) => e.kind === 'gw.report').map((e: any) => e.data.k);
console.log('Lead was told:', ents.reverse().join(' -> '), '| revise_job had returned accepted; no report mentions the dropped revision');
await h.close(ctx);
