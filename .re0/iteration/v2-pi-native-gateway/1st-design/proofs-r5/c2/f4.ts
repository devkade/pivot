// F4: two gw.user inputs (threads t1,t2) merged by steer into ONE run => both submissions share ONE answer EntryId.
// Fix: egress delivers each settled answer to every distinct thread among the inputs that share it; Outbound.id = <answerEntry>@<thread>.
import { ctx, call, answer, lastText, Type, routeAnswers, sleep } from "./gw.ts";
import { makeModels } from "./common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe", execute: async () => { await sleep(800); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async (req: any) => lastText(req).text.startsWith("T1") ? call([["slow", {}]]) : answer("single answer covering both"), 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const inp = (t: string, thread: string, id: string) => root.submit({ type: "input", content: t, requestId: id, whenBusy: "steer", entry: { kind: "gw.user", data: { thread, req: id } } }, ctx);
const a = await inp("T1 question from thread 1", "t1", "in:m1"); await sleep(200);
const b = await inp("T2 question from thread 2", "t2", "in:m2");
const sa: any = await a.wait(ctx), sb: any = await b.wait(ctx);
console.log("submissions:", JSON.stringify({ t1: sa.answer, t2: sb.answer, sameEntryId: sa.answer === sb.answer }));
const seenOut = new Set<string>();
const outs = await routeAnswers(root, h);
console.log("egress deliveries:", JSON.stringify(outs.map((o) => ({ id: o.id, to: o.to, text: o.text }))));
outs.forEach((o) => seenOut.add(o.id));
console.log("distinct ids:", new Set(outs.map((o) => o.id)).size === outs.length, "| both threads served:", ["t1", "t2"].every((t) => outs.some((o) => o.to === t)));
const again = await routeAnswers(root, h, seenOut);
console.log("pump re-run after delivery (dedupe on id): ", again.length, "new deliveries");
await h.close(ctx); process.exit(0);
