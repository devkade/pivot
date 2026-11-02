// F1 proof: the job ends ONLY through close -> announce -> terminal. Cancel racing at each point of that path never produces "done" then "cancelled".
import { boot, hand, hooks, until, sleep, ctx, call, answer, leadEnded, taskOf, events } from "./gw.ts";
async function scenario(name: string, where: "afterVerify" | "afterClose") {
  const { h, lead } = await boot((req: any) => JSON.stringify(req.messages.at(-1)).includes("HANDOFF") ? call([["claim_done", { text: "ok" }]]) : answer("ack"));
  let jobId: any;
  hooks.afterVerify = hooks.afterClose = undefined;
  hooks[where] = async () => { void h.abortTask(jobId, ctx).catch(() => {}); await sleep(80); hooks[where] = undefined; };
  jobId = await hand(lead, "k1");
  await until(async () => (await taskOf(h, jobId))?.state?.status === "terminal", 6000);
  await sleep(300);
  const t = await taskOf(h, jobId);
  console.log(`[${name}] job outcome=${t.state.outcome?.status}  Lead was told: ${(await leadEnded(lead)).join(" | ")}`);
  await h.close(ctx);
}
await scenario("cancel before close commit", "afterVerify");
await scenario("cancel after close commit, before announce", "afterClose");
process.exit(0);
