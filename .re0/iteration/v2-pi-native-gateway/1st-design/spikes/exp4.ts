// Experiment 4: Lead cancel (root.abort) while a background job + lane run. Does the job survive? What happens to queued Lead inputs?
import { ctx, call, answer, lastText, makeModels } from "./common.ts";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { Job, Gw, until } from "./job.ts";
const { models, model } = makeModels(async (req) => {
  const t = lastText(req).text;
  if (t.startsWith("SLOW")) { await new Promise((r) => setTimeout(r, 1500)); return answer("lead slow answer"); }
  return answer(`ok: ${t.slice(0, 20)}`);
}, 50);
const registry = createRegistry(); registry.install(Gw);
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const jobId = await root.commit(async (tx) => tx.createTask(Job, { brief: "x" }, { ownership: { kind: "conversation" }, background: true }), ctx);
await until(async () => ((await h.getTask(jobId, ctx)) as any)?.state?.status === "sleeping");
const slow = await root.submit({ type: "input", content: "SLOW think about everything" }, ctx);
await new Promise((r) => setTimeout(r, 200));
const queued = await root.submit({ type: "input", content: "user message queued behind" }, ctx);
await root.abort(ctx);
const s1: any = await slow.wait(ctx), s2: any = await queued.wait(ctx);
const job: any = await h.getTask(jobId, ctx);
console.log(JSON.stringify({ leadRun: `${s1.status} ${s1.reason ?? ""}`, queuedInput: `${s2.status} ${s2.reason ?? ""}`, jobAfterLeadAbort: job.state.status, jobAbortMarked: job.abortRequested }));
await h.close(ctx);
