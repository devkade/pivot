// Probe: abortTask(job) while job is in `finish` between port.report(done) and port.report(result) / commit.
import { ctx, answer, makeModels } from "./exp-ref/common.ts";
import { configure, createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const log: string[] = [];
let leadId: any;
const w = async (rt: any, c: any, id: string, t: string) => {
  const lead = (await rt.conversation(leadId, c))!;
  const s = await lead.submit({ type: "write", requestId: id, entry: { kind: "gw.report", data: { t }, model: [{ role: "user", content: t, timestamp: 0 }] } }, c);
  log.push(`wrote ${t} aborted=${rt.signal.aborted}`);
};
const Job = defineTask<{}, any, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "finish" }),
  phases: {
    finish: async (job, rt, c) => {
      await w(rt, c, "res:done", "DONE");
      await new Promise((r) => setTimeout(r, 400));   // abort arrives here (e.g. slow Surface/egress, or just scheduling)
      try { await w(rt, c, "res:result", "RESULT"); } catch (e: any) { log.push("result write threw " + e.message); }
      try { await rt.commit(async () => ({ status: "terminal", outcome: { status: "completed" } }), c); log.push("terminal completed committed"); }
      catch (e: any) { log.push("commit rejected: " + e.message); }
    },
  },
  abort: async (j, rt, c) => { await w(rt, c, "res:cancelled", "CANCELLED"); await rt.commit(async () => ({ status: "terminal", outcome: { status: "aborted" } }), c); },
});
const { models, model } = makeModels(() => answer("ok"), 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "gw", tasks: [Job] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume(); leadId = root.id;
const jobId = await root.commit(async (tx) => tx.createTask(Job, {}, { ownership: { kind: "conversation" }, background: true }), ctx);
await new Promise((r) => setTimeout(r, 150));
await h.abortTask(jobId, ctx);
await new Promise((r) => setTimeout(r, 800));
const t: any = await h.getTask(jobId, ctx);
console.log(log.join("\n")); console.log("job outcome", JSON.stringify(t.state), "abortRequested", t.abortRequested);
console.log((await root.entries({}, 100, "asc" as any, ctx).catch(()=>({items:[]}))).items?.length);
const es = (await root.entries({ order: "ascending" }, 100, undefined, ctx)).items.map((e: any) => `${e.kind}:${e.data?.t ?? ""}`);
console.log("LEAD transcript:", es.join(" | "));
await h.close(ctx);
