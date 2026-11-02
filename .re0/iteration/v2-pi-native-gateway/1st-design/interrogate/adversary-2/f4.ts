// F4: inform = write{kind,data,model}. Egress reads notices from Lead TRANSCRIPT entries. Check when an inform write becomes an entry:
// (a) Lead mid-tool-round, (b) Lead mid-tool-round then /cancel (root.abort) -- "queued writes stay".
import { ctx, call, answer, lastText, makeModels, Type } from "./exp-ref/common.ts";
import { InboxDoc, createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await new Promise((r) => setTimeout(r, 1000)); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async (req) => { const l = lastText(req); if (l.text.startsWith("USER")) return call([["slow", {}]]); return answer("lead ok"); }, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const kinds = async () => (await root.commit(async (tx: any) => (await tx.scanEntries({ conversationId: root.id, order: "ascending" }, 100)).items.map((e: any) => e.kind), ctx));
const inform = (id: string, text: string) => root.submit({ type: "write", requestId: id, entry: { kind: "gw.report", data: { text }, model: [{ role: "user", content: text }] } as any }, ctx);
const inbox = async () => ((await h.snapshot(InboxDoc, root.id, ctx)) as any).items.map((i: any) => i.mode);
console.log("idle: inform ->", (await (await inform("res:1", "[done 1]")).wait(ctx) as any).status, await kinds());
await root.submit({ type: "input", content: "USER go", whenBusy: "steer" }, ctx);
await new Promise((r) => setTimeout(r, 200));
const d = await inform("done:2", "[done 2]"); const r = await inform("res:2", "[result 2]");
console.log("mid-run: entries now", await kinds(), "inbox", await inbox());
await root.abort(ctx);
await new Promise((r) => setTimeout(r, 300));
console.log("after /cancel (Lead idle): entries", await kinds(), "inbox", await inbox(), "done-write status", (await h.submission((d as any).id, ctx).then((s: any) => s?.status?.(ctx))) ?? "?");
await new Promise((r) => setTimeout(r, 2500));
console.log("2.5s later, Lead idle: entries", await kinds(), "inbox", await inbox());
await (await root.submit({ type: "input", content: "hello", whenBusy: "steer" }, ctx)).wait(ctx);
console.log("after next USER input: entries", await kinds(), "inbox", await inbox());
await h.close(ctx);
