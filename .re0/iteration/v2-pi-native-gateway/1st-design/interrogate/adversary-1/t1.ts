// Finding probe: inform write (model-visible) on IDLE lead; ordering of done/result; dedupe by requestId
import { ctx, answer, makeModels } from "./exp-ref/common.ts";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const { models, model } = makeModels(() => answer("ok"), 50);
const h = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const w = (id: string, t: string) => root.submit({ type: "write", requestId: id, entry: { kind: "gw.report", data: { t }, model: [{ role: "user", content: t, timestamp: 0 }] } as any }, ctx);
const a = await w("res:1:done", "DONE"); const b = await w("res:1:result", "RESULT");
const a2 = await w("res:1:done", "DONE"); 
console.log("settle", JSON.stringify(await a.wait(ctx)), JSON.stringify(await b.wait(ctx)), JSON.stringify(await a2.wait(ctx)));
const es = (await root.entries({}, 100, undefined, ctx)).items.map((e: any) => `${e.id}:${e.kind}:${e.data?.t ?? ""}`);
console.log(es.join("\n"));
await h.close(ctx);
