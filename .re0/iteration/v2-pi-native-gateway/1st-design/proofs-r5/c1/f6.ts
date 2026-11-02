// F6 proof. Adapted from repros/a3/d1.ts. Intent: a revise placed after a claim is never dropped: the stale claim is not verified/sealed,
// the revise run completes, the NEW claim is what gets verified, and a revise arriving after the seal is visibly refused (not "accepted").
import { boot, hand, hooks, events, stamp, resetClock, until, sleep, ctx, call, answer, readFacts, viewJob, wakes } from "./fixed.ts";
resetClock();
const { h, lead } = await boot((req: any) => {
  const last = JSON.stringify(req.messages.at(-1));
  if (last.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (last.includes("REVISE")) return call([["work", { ms: 300 }]]);
  if (req.messages.at(-1).role === "toolResult" && last.includes("worked")) return call([["claim_done", { text: "v2 (after revise)" }]]);
  return answer("ok");
});
let jobId: any, lane: any, once = false;
hooks.beforeVerify = async () => {
  if (once) return; once = true;
  lane = ((await h.getTask(jobId, ctx)) as any).state.checkpoint.lane;
  await (await (await h.conversation(lane, ctx))!.submit({ type: "input", content: "REVISE: also do X", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: {} } } as any, ctx));
  stamp("revise delivered after claim v1, before the seal commit");
};
jobId = await hand(lead, "k1");
await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 8000);
const f = await readFacts(h, lane);
console.log(events.join("\n"));
console.log("lane transcript : " + f.all.filter((e: any) => String(e.kind).startsWith("gw.")).map((e: any) => e.kind + (e.data?.text ? `(${e.data.text})` : "")).join(" | "));
console.log("job outcome     : " + JSON.stringify(((await h.getTask(jobId, ctx)) as any).state.outcome));
const wakeEntry = (await lead.entries({ order: "ascending" }, 50, undefined, ctx)).items.find((e: any) => e.kind === "gw.wake");
console.log("Lead wake text  : " + JSON.stringify(wakeEntry?.data));
// late revise after the seal must be REFUSED, not silently accepted
const late = await (await (await h.conversation(lane, ctx))!.submit({ type: "input", content: "REVISE: too late", whenBusy: "steer", requestId: "rev:2", entry: { kind: "gw.revise", data: {} } } as any, ctx)).wait(ctx);
console.log(`late revise     : status=${late.status} reason=${(late as any).reason}   (revise_job maps this to "job already finished, result stands")`);
await h.close(ctx); process.exit(0);
