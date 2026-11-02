// Probe: finish-step tombstone (configure model:null) while the lane is RUNNING a revise round that arrived after the claim.
import { ctx, answer, makeModels, call, Type } from "./exp-ref/common.ts";
import { configure, createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
let n = 0; const ev: string[] = [];
const side = defineTool({ name: "side_effect", description: "x", parameters: Type.Object({}), replay: "safe",
  execute: async () => { ev.push("lane tool side_effect EXECUTED"); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async () => { n++; ev.push(`lane model call #${n}`); await new Promise((r) => setTimeout(r, 600)); return n === 1 ? call([["side_effect", {}]]) : answer("revised"); }, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "lane", tools: [side] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const lane = await root.commit(async (tx) => { const c = await tx.createConversation({ ownership: { kind: "ownerless" } }); await configure(tx, c.id, { model }); return c.id; }, ctx);
const conv = (await h.conversation(lane, ctx))!;
const sub = await conv.submit({ type: "input", content: "REVISE: please also do X (queued by revise_job after claim)" }, ctx);
await new Promise((r) => setTimeout(r, 300));
ev.push("T: job `finish` commit tombstones lane (run in flight)");
await root.commit(async (tx) => { await configure(tx, lane, { model: null }); }, ctx);
const s: any = await sub.wait(ctx);
ev.push(`revise submission settled: ${s.status} ${s.reason ?? ""}`);
await new Promise((r) => setTimeout(r, 1500));
console.log(ev.join("\n"));
const es = (await conv.entries({ order: "ascending" }, 100, undefined, ctx)).items.map((e: any) => e.kind);
console.log("lane transcript kinds:", es.join(","));
await h.close(ctx); process.exit(0);
