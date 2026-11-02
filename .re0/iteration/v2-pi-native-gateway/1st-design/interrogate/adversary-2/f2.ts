// F2: (a) a withdrawn requestId is permanently dead (confirms rule) (b) race: wake queued AFTER the pi.inbox snapshot but BEFORE root.abort() is withdrawn and never re-sent;
//     the job's next watch tick re-reports the same key => dedupe returns the withdrawn submission => report silently lost.
import { ctx, call, answer, lastText, makeModels, Type } from "./exp-ref/common.ts";
import { InboxDoc, createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await new Promise((r) => setTimeout(r, 1000)); return { output: [{ type: "text", text: "ok" }] }; } });
const seen: string[] = [];
const { models, model } = makeModels(async (req) => {
  const l = lastText(req); if (l.role === "user") seen.push(l.text);
  if (l.text.startsWith("USER")) return call([["slow", {}]]);
  return answer("lead: " + l.text.slice(0, 30));
}, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const wake = (key: string, id = key) => root.submit({ type: "input", content: `WAKE ${key}`, requestId: id, whenBusy: "followUp", entry: { kind: "gw.report", data: { key } } }, ctx);
await root.submit({ type: "input", content: "USER busy", whenBusy: "steer" }, ctx);
await new Promise((r) => setTimeout(r, 200));
await wake("ask:A");
const snap = ((await h.snapshot(InboxDoc, root.id, ctx)) as any).items.filter((i: any) => i.entry?.kind === "gw.report").map((i: any) => i.entry.data.key);
await wake("ask:B");                       // job tick lands between snapshot and abort
await root.abort(ctx);
for (const k of snap) await wake(k, `${k}:after:c1`);
await new Promise((r) => setTimeout(r, 500));
const again = await wake("ask:B");         // job's next watch tick: planReports re-emits same key (ask still open)
const st: any = await again.wait(ctx);
console.log(JSON.stringify({ snapshotSaw: snap, askB_retry_status: `${st.status} ${st.reason ?? ""}`, leadEverSawWake: seen.filter((t) => t.startsWith("WAKE")) }));
await h.close(ctx);
