// F1 proof. Adapted from repros/a1/t2.ts + a3/c1-c3.ts. Abort races the job's end at BOTH sides of the seal commit.
// Intent: user never hears "done" and then "cancelled": outcome and the Lead's report always agree.
import { boot, hand, hooks, wakes, until, sleep, ctx, call, answer, leadKinds } from "./fixed.ts";
async function scenario(name: string, where: "beforeSeal" | "afterSeal") {
  wakes.length = 0;
  const { h, lead } = await boot((req: any) => JSON.stringify(req.messages.at(-1)).includes("HANDOFF") ? call([["claim_done", { text: "draft ready" }]]) : answer("ok"));
  let jobId: any;
  hooks.beforeSeal = hooks.afterSeal = undefined;
  hooks[where] = async () => { void h.abortTask(jobId, ctx); await sleep(80); };    // cancel_job lands exactly here
  jobId = await hand(lead, name);
  await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 6000);
  await sleep(200);
  const t: any = await h.getTask(jobId, ctx);
  console.log(`[${name}] abort ${where}: outcome=${t.state.outcome?.status} abortRequested=${t.abortRequested} Lead entries=${(await leadKinds(lead)).join(" | ")} wakes=[${wakes}]`);
  await h.close(ctx);
}
await scenario("A", "beforeSeal");   // expect aborted + cancelled report only
await scenario("B", "afterSeal");    // expect completed + ONE done wake only (abort arrives too late: job is already sealed)
process.exit(0);
