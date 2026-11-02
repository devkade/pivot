// F5: dedupe of inform writes by requestId, and requestId dedupe across type (write vs input) + the ordering of done/result vs a wake input placed in the same run.
import { ctx, call, answer, lastText, makeModels, Type } from "./exp-ref/common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await new Promise((r) => setTimeout(r, 600)); return { output: [{ type: "text", text: "ok" }] }; } });
const reqs: string[] = [];
const { models, model } = makeModels(async (req) => { const l = lastText(req);
  reqs.push(req.messages.filter((m: any) => m.role !== "system").map((m: any) => (typeof m.content === "string" ? m.content : m.content.map((p: any) => p.text ?? p.type).join("|")).slice(0, 18)).join(" / "));
  if (l.text.startsWith("USER")) return call([["slow", {}]]); return answer("lead ok"); }, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const kinds = async () => (await root.commit(async (tx: any) => (await tx.scanEntries({ conversationId: root.id, order: "ascending" }, 100)).items.map((e: any) => e.kind + (e.data?.t ? ":" + e.data.t : "")), ctx));
const inform = (id: string, t: string) => root.submit({ type: "write", requestId: id, entry: { kind: "gw.report", data: { t }, model: [{ role: "user", content: t }] } as any }, ctx);
await root.submit({ type: "input", content: "USER go", whenBusy: "steer" }, ctx);
await new Promise((r) => setTimeout(r, 150));
const a = await inform("done:1", "DONE"); const a2 = await inform("done:1", "DONE"); const b = await inform("res:1", "RESULT");
const w = await root.submit({ type: "input", content: "WAKE", requestId: "ask:1", whenBusy: "followUp", entry: { kind: "gw.report", data: { t: "WAKE" } } }, ctx);
console.log("dup write same submission id:", (a as any).id === (a2 as any).id);
await w.wait(ctx);
console.log(JSON.stringify(await kinds()));
console.log(reqs.join("\n"));
await h.close(ctx);
