// F7 proof: after failed verify + revise, a lane that stops WITHOUT a new claim is blocked(lane_idle_no_claim), not "running".
import { boot, hand, opts, until, sleep, ctx, call, answer, taskOf, readFacts, requestDown, viewJob } from "./gw.ts";
const route = (req: any) => { const txt = JSON.stringify(req.messages.at(-1));
  if (txt.includes("ENDED")) return answer("ack");
  if (txt.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (txt.includes("GW.REVISE")) return answer("Sure, I will look into it later.");     // prose only, no claim, no ask
  return answer("ok"); };
const { h, lead } = await boot(route);
opts.verifyOk = () => false;
const jobId = await hand(lead, "k1"); let lane: any;
await until(async () => { const t: any = await taskOf(h, jobId); lane = t.state.checkpoint?.lane; return lane && (await readFacts(h, lane)).ents.some((e: any) => e.kind === "gw.verify"); });
const st = async () => { const f = await readFacts(h, lane); const v = viewJob({ abortRequested: false, idle: f.idle, ents: f.ents }); return `idle=${f.idle} -> ${v.state}${v.why ? "(" + v.why + ")" : ""}`; };
console.log("after failed verify          :", await st());
await requestDown(lane, "revise", "fix it", "c1", lead);
await until(async () => (await readFacts(h, lane)).ents.some((e: any) => e.kind === "gw.revise")); await sleep(300);
console.log("lane idle, revised, no claim :", await st());
await h.close(ctx); process.exit(0);
