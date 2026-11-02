// F1: /cancel rule only re-sends wake reports found in pi.inbox; a wake that is the RUNNING input (already placed) is aborted too and never re-sent.
import { ctx, call, answer, lastText, makeModels, Type } from "./exp-ref/common.ts";
import { InboxDoc, createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async (_a: any, api: any) => { await new Promise((r) => setTimeout(r, 1500)); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async (req) => {
  const l = lastText(req);
  if (l.role === "user" && l.text.includes("WAKE")) return call([["slow", {}]]);
  return answer("lead: " + l.text.slice(0, 30));
}, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const wake = (id: string, key: string) => root.submit({ type: "input", content: `WAKE ${key}`, requestId: id, whenBusy: "followUp", entry: { kind: "gw.report", data: { key, kind: "ask" } } }, ctx);
const w1 = await wake("ask:1", "ask:1");           // Lead idle -> starts a run immediately (placed)
await new Promise((r) => setTimeout(r, 200));
const w2 = await wake("ask:2", "ask:2");           // queued behind
const snap = async () => ((await h.snapshot(InboxDoc, root.id, ctx)) as any)?.items ?? [];
// ---- /cancel exactly as sketch 0.3(9): snapshot pi.inbox; root.abort(); re-submit withdrawn gw.report WAKEs with new requestIds
const withdrawn = (await snap()).filter((i: any) => i.entry?.kind === "gw.report");
await root.abort(ctx);
const resent: string[] = [];
for (const i of withdrawn) { await root.submit({ type: "input", content: i.content, entry: i.entry, requestId: `${i.entry.data.key}:after:c1`, whenBusy: "followUp" }, ctx); resent.push(i.entry.data.key); }
await new Promise((r) => setTimeout(r, 300));
const s1: any = await w1.wait(ctx), s2: any = await w2.wait(ctx);
console.log(JSON.stringify({ w1_settled: `${s1.status} ${s1.reason ?? ""}`, w2_settled: `${s2.status} ${s2.reason ?? ""}`, resentByCancelRule: resent }));
await h.close(ctx);
