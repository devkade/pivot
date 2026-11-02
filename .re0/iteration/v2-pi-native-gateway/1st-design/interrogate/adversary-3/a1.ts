// Probe A: INFORM = submit write{kind,data,model} to an IDLE Lead. Is it appended (egress can read it) or queued in pi.inbox until next input?
import { ctx, answer, makeModels } from "./common.ts";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const { models, model } = makeModels(() => answer("ok"), 20);
const h = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
await (await root.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
const s: any = await root.submit({ type: "write", requestId: "done:j1", entry: { kind: "gw.report", data: { kind: "done" }, model: [{ role: "user", content: "[gw] job j1 done", timestamp: 0 }] } as any }, ctx);
await new Promise((r) => setTimeout(r, 500));
const ents = (await root.entries({}, 100, undefined, ctx)).items.map((e: any) => e.kind);
const view: any = await root.view?.(ctx) ?? null;
console.log("Lead idle, after inform write; entries:", ents.join(","));
console.log("gw.report in transcript:", ents.includes("gw.report"));
try { console.log("inbox:", JSON.stringify((await (root as any).snapshot?.(ctx))?.docs?.["pi.inbox"] ?? "n/a")); } catch (e) { console.log("inbox err", String(e)); }
const st = await Promise.race([s.wait(ctx).then((x: any) => "settled:" + x.status), new Promise((r) => setTimeout(() => r("NOT SETTLED after 500ms"), 800))]);
console.log("write submission:", st);
await h.close(ctx);
