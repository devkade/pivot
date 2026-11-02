// Probe C3: cancel_job lands after the "done" INFORM is written, before "result". User hears done, then cancelled; no result. Also: is the job state any term the Lead can reconcile?
import { boot, hand, hooks, leadReports, opts, until, sleep, ctx, call, answer } from "./proto.ts";
const { h, lead } = await boot((req: any) => {
  const r = req.messages.at(-1).role;
  if (r === "user" && JSON.stringify(req.messages.at(-1)).includes("HANDOFF")) return call([["claim_done", { text: "ok" }]]);
  return answer("ok");
});
let jobId: any;
hooks.afterDone = async () => { void h.abortTask(jobId, ctx); await sleep(50); };
jobId = await hand(lead, "k1");
await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "terminal", 6000);
const t: any = await h.getTask(jobId, ctx);
const ents = (await lead.entries({}, 100, undefined, ctx)).items.filter((e: any) => e.kind === "gw.report").map((e: any) => e.id + ":" + e.data.k);
console.log("job terminal outcome:", JSON.stringify(t.state.outcome ?? t.state));
console.log("Lead gw.report entries (what egress tells the user):", ents.join(" -> "));
await h.close(ctx);
