// F5 proof. Adapted from repros/a1/t4.ts. Intent: after the job is terminal (or sealed) the lane never executes another tool.
//  (1) complete path: a revise puts the lane in flight DURING verify -> the in-tx quiescence guard must refuse the seal.
//  (2) cancel path: abortTask with a lane run in flight -> bottom-up abort; no tool runs after the job's terminal commit.
import { boot, hand, hooks, events, stamp, resetClock, until, sleep, ctx, call, answer, readFacts, wakes } from "./fixed.ts";
// ---- (1) ----
{
  resetClock(); wakes.length = 0; let n = 0;
  const { h, lead } = await boot(async (req: any) => {
    const last = JSON.stringify(req.messages.at(-1)); n++;
    if (last.includes("HANDOFF")) return call([["claim_done", { text: "v1" }]]);
    if (last.includes("REVISE")) return call([["work", { ms: 500 }]]);
    if (req.messages.at(-1).role === "toolResult" && last.includes("worked")) return call([["claim_done", { text: "v2" }]]);
    return answer("ok");
  });
  let jobId: any, lane: any;
  let once = false;
  hooks.beforeVerify = async () => {
    if (once) return; once = true;
    lane = ((await h.getTask(jobId, ctx)) as any).state.checkpoint.lane;
    await (await (await h.conversation(lane, ctx))!.submit({ type: "input", content: "REVISE: also X", whenBusy: "steer", requestId: "rev:1", entry: { kind: "gw.revise", data: {} } } as any, ctx));
    await sleep(100); stamp("revise placed; lane run in flight (live=" + (await readFacts(h, lane)).live + ") -> job attempts to seal now");
  };
  jobId = await hand(lead, "k1");
  await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 8000);
  stamp("job terminal: " + JSON.stringify(((await h.getTask(jobId, ctx)) as any).state.outcome));
  await sleep(700);
  const f = await readFacts(h, lane);
  console.log("(1) events:\n  " + events.join("\n  "));
  console.log("(1) lane gw entries: " + f.ents.map((e: any) => e.kind + (e.data?.text ? `(${e.data.text})` : "")).join(", ") + " | done wakes: " + wakes.filter((w) => w === "done").length);
  await h.close(ctx);
}
// ---- (2) ----
{
  resetClock(); wakes.length = 0;
  const { h, lead } = await boot(async (req: any) => JSON.stringify(req.messages.at(-1)).includes("HANDOFF") ? call([["work", { ms: 600 }]]) : answer("ok"));
  const jobId = await hand(lead, "k2");
  await sleep(300); stamp("cancel_job -> abortTask while lane tool is running");
  await h.abortTask(jobId, ctx);
  await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 8000);
  stamp("job terminal: " + JSON.stringify(((await h.getTask(jobId, ctx)) as any).state.outcome));
  await sleep(1200);
  console.log("(2) events:\n  " + events.join("\n  "));
  await h.close(ctx);
}
process.exit(0);
