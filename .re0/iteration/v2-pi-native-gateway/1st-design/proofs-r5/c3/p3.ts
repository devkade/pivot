// F5 proof: the job never closes while the lane is busy, close is guarded IN the commit, and cancel aborts the lane bottom-up. No lane tool runs after the close entry.
import { boot, hand, hooks, until, sleep, ctx, call, answer, taskOf, readFacts, requestDown, events, leadEnded } from "./gw.ts";
const route = async (req: any) => {
  const last = req.messages.at(-1); const txt = JSON.stringify(last);
  if (txt.includes("ENDED")) return answer("ack");
  if (last.role === "toolResult") return call([["claim_done", { text: "v2 after side effect" }]]);
  if (txt.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
  if (txt.includes("GW.REVISE")) { await sleep(500); return call([["side_effect", {}]]); }   // lane run in flight when the job wants to finish
  return answer("ok");
};
const lanePost = async (h: any, lane: any) => { const f = await readFacts(h, lane); const i = f.all.findIndex((e: any) => e.kind === "gw.close"); return { kinds: f.all.map((e: any) => e.kind), afterClose: i < 0 ? [] : f.all.slice(i + 1).map((e: any) => e.kind) }; };

console.log("--- (1) revise arrives in the window between 'verify read' and 'close commit', lane then runs a tool round");
{
  const { h, lead } = await boot(route);
  let jobId: any, lane: any, injected = false;
  hooks.afterVerify = async () => { if (injected) return; injected = true; lane = (await taskOf(h, jobId)).state.checkpoint.lane;
    events.push("T: revise request lands in the window (job has already decided to close)");
    events.push("requestDown -> " + await requestDown(lane, "revise", "also do X", "c1", lead)); };
  jobId = await hand(lead, "k1");
  await until(async () => (await taskOf(h, jobId))?.state?.status === "terminal", 8000); await sleep(200);
  console.log(events.filter((e) => !e.startsWith("tick:running")).join("\n"));
  const p = await lanePost(h, lane);
  console.log("lane transcript:", p.kinds.join(","));
  console.log("entries AFTER gw.close:", JSON.stringify(p.afterClose), "| job:", (await taskOf(h, jobId)).state.outcome.status, "| Lead told:", (await leadEnded(lead)).join());
  await h.close(ctx);
}
events.length = 0; hooks.afterVerify = undefined;
console.log("--- (2) cancel_job while the lane is mid model call (its next action is side_effect): lane is aborted bottom-up, tool never runs");
{
  const { h, lead } = await boot(route);
  let jobId: any, lane: any;
  jobId = await hand(lead, "k2");
  await until(async () => { const t: any = await taskOf(h, jobId); lane = t.state.checkpoint?.lane; return lane && (await readFacts(h, lane)).ents.some((e: any) => e.kind === "gw.claim"); });
  await requestDown(lane, "revise", "do X", "c2", lead);
  await until(async () => !(await readFacts(h, lane)).idle);       // lane run in flight (inside the 500ms model call)
  events.push("T: abortTask(job) while lane run in flight");
  await h.abortTask(jobId, ctx);
  await until(async () => (await taskOf(h, jobId)).state.status === "terminal"); await sleep(900);
  console.log(events.filter((e) => !e.startsWith("tick:")).join("\n"));
  const p = await lanePost(h, lane);
  console.log("lane transcript:", p.kinds.join(","), "| entries after close:", JSON.stringify(p.afterClose), "| job:", (await taskOf(h, jobId)).state.outcome.status, "| side_effect ran:", events.some((e) => e.includes("EXECUTED")), "| Lead told:", (await leadEnded(lead)).join());
  await h.close(ctx);
}
process.exit(0);
