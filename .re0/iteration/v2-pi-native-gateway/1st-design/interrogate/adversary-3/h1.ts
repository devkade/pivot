// Probe H: verify fails -> Lead revises -> lane replies with plain text and stops (no claim_done, no ask). Sketch rule: "!live && no open ask && no claim -> blocked(lane_idle_no_claim) | else running".
import { boot, hand, hooks, opts, until, sleep, ctx, call, answer, readFacts, viewJob } from "./proto.ts";
const { h, lead } = await boot((req: any) => {
  const last = JSON.stringify(req.messages.at(-1));
  if (last.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (last.includes("REVISE")) return answer("Sure, I will look into it later.");   // lane ends its run with prose, never claims again
  return answer("ok");
});
let verifies = 0; opts.verifyOk = () => false;
const jobId = await hand(lead, "k1");
await until(async () => { const t: any = await h.getTask(jobId, ctx); return t.state.checkpoint?.phase === "watch" && (await readFacts(h, t.state.checkpoint.lane)).ents.some((e) => e.kind === "gw.verify"); }, 6000);
const t: any = await h.getTask(jobId, ctx); const lane = t.state.checkpoint.lane;
const v = async () => { const f = await readFacts(h, lane); return `live=${f.live} -> ${viewJob({ abortRequested: false, live: f.live, ents: f.ents })}`; };
console.log("after failed verify:        ", await v());
const conv = (await h.conversation(lane, ctx))!;
await (await conv.submit({ type: "input", content: "REVISE: fix it", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: { patch: {} } } } as any, ctx)).wait(ctx);
await sleep(300);
console.log("lane idle, revised, no claim:", await v(), "(for 10s of polling it never changes; lane produced no claim and no ask)");
await h.close(ctx);
