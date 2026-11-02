// F7 proof. Adapted from repros/a3/h1.ts. Intent: after a failed verify + revise, a lane that stops WITHOUT a new claim is
// blocked(lane_idle_no_claim), not "running".
import { boot, hand, opts, until, sleep, ctx, call, answer, readFacts, viewJob } from "./fixed.ts";
const { h, lead } = await boot((req: any) => {
  const last = JSON.stringify(req.messages.at(-1));
  if (last.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (last.includes("REVISE")) return answer("Sure, I will look into it later.");
  return answer("ok");
});
opts.verifyOk = () => false;
const jobId = await hand(lead, "k1");
await until(async () => { const t: any = await h.getTask(jobId, ctx); return t.state.checkpoint?.phase === "watch" && (await readFacts(h, t.state.checkpoint.lane)).ents.some((e: any) => e.kind === "gw.verify"); }, 6000);
const lane = ((await h.getTask(jobId, ctx)) as any).state.checkpoint.lane;
const v = async () => { const f = await readFacts(h, lane); return `live=${f.live} queuedDown=${f.queuedDown} -> ${viewJob(f)}`; };
console.log("after failed verify          :", await v());
await (await (await h.conversation(lane, ctx))!.submit({ type: "input", content: "REVISE: fix it", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: {} } } as any, ctx)).wait(ctx);
await sleep(300);
console.log("lane idle, revised, no claim :", await v(), "   (baseline printed: running)");
await h.close(ctx); process.exit(0);
