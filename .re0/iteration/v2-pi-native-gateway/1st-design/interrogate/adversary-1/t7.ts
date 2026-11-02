// Probe: Lead tool cancel_job -> harness.abortTask(job); job abort handler does INFORM write (model-visible) into the Lead, which is mid tool round.
import { ctx, answer, makeModels, call, Type } from "./exp-ref/common.ts";
import { createRegistry, defineExtension, defineTask, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
let H: any, leadId: any, jobId: any; const log: string[] = []; const t0 = Date.now(); const L = (s: string) => log.push(`${Date.now() - t0}ms ${s}`);
const Job = defineTask<{}, any, null>({ name: "gw.job", version: 1, initial: () => ({ phase: "watch" }),
  phases: { watch: async (j, rt, c) => { await rt.commit(() => ({ status: "sleeping", until: rt.now() + 60_000, checkpoint: { phase: "watch" } }), c); } },
  abort: async (j, rt, c) => { L("abort handler start"); const lead = (await rt.conversation(leadId, c))!;
    const s = await lead.submit({ type: "write", requestId: "cancelled:1", entry: { kind: "gw.report", data: { k: "cancelled" }, model: [{ role: "user", content: "CANCELLED", timestamp: 0 }] } }, c);
    L("abort handler: inform submitted"); await rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c); L("abort handler: terminal"); } });
const cancel = defineTool({ name: "cancel_job", description: "x", parameters: Type.Object({}), replay: "safe",
  execute: async (_a, _api, c) => { L("tool: abortTask..."); const r = await H.abortTask(jobId, c); L("tool: abortTask -> " + r); return { output: [{ type: "text", text: "cancelling " + r }] }; } });
const { models, model } = makeModels((req: any) => { const last = req.messages.at(-1); return last.role === "toolResult" ? answer("done") : call([["cancel_job", {}]]); }, 20);
const registry = createRegistry(); registry.install(defineExtension({ name: "gw", tasks: [Job], tools: [cancel] }));
H = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await H.root(ctx, { agent: { model } }); H.resume(); leadId = root.id;
jobId = await root.commit(async (tx: any) => tx.createTask(Job, {}, { ownership: { kind: "conversation" }, background: true }), ctx);
await new Promise((r) => setTimeout(r, 200));
const s = await root.submit({ type: "input", content: "cancel the job" }, ctx);
const r: any = await Promise.race([s.wait(ctx), new Promise((r) => setTimeout(() => r("TIMEOUT 5s"), 5000))]);
console.log(log.join("\n")); console.log("lead run:", JSON.stringify(r)?.slice(0, 120));
process.exit(0);
