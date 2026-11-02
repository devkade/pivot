// F3: egress "(b) the assistant answer EntryId of a settled gw.user submission -> deliver to that input's thread (exact)".
// Two users in different threads; 2nd input steers into the 1st's tool round => both submissions settle with the SAME answer EntryId.
import { ctx, call, answer, lastText, makeModels, Type } from "./exp-ref/common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await new Promise((r) => setTimeout(r, 800)); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async (req) => {
  const l = lastText(req);
  if (l.text.startsWith("T1")) return call([["slow", {}]]);
  return answer("single answer covering both");
}, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const inp = (t: string, thread: string, id: string) => root.submit({ type: "input", content: t, requestId: id, whenBusy: "steer", entry: { kind: "gw.user", data: { thread } } }, ctx);
const a = await inp("T1 question from thread 1", "t1", "in:m1");
await new Promise((r) => setTimeout(r, 200));
const b = await inp("T2 question from thread 2", "t2", "in:m2");
const sa: any = await a.wait(ctx), sb: any = await b.wait(ctx);
console.log(JSON.stringify({ t1: { status: sa.status, answer: sa.answer }, t2: { status: sb.status, answer: sb.answer }, sameEntryId: sa.answer === sb.answer }));
await h.close(ctx);
