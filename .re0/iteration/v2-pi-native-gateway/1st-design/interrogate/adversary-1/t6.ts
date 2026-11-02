// Probe: /cancel while the Lead is RUNNING a wake (verify_failed). Design snapshots docs["pi.inbox"] and re-submits withdrawn wakes.
import { ctx, answer, makeModels, lastText } from "./exp-ref/common.ts";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const seen: string[] = [];
const { models, model } = makeModels(async (req) => { const t = lastText(req).text; seen.push(t.slice(0, 30)); await new Promise((r) => setTimeout(r, 700)); return answer("handled " + t.slice(0, 10)); }, 50);
const h = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const wake = await root.submit({ type: "input", content: "WAKE ver:42 verify_failed: report.md missing", whenBusy: "followUp", requestId: "ver:42", entry: { kind: "gw.report", data: { kind: "verify_failed" } } }, ctx);
await new Promise((r) => setTimeout(r, 250));            // the Lead model is now working on the wake
const st: any = await root.viewState(ctx);
console.log("pi.inbox snapshot taken by /cancel:", JSON.stringify(st.value.docs["pi.inbox"]), "| pi.live.run:", JSON.stringify(st.value.docs["pi.live"]?.run)); st.dispose?.();
await root.abort(ctx);
console.log("wake submission:", JSON.stringify(await wake.wait(ctx)));
await new Promise((r) => setTimeout(r, 1000));
console.log("lead model calls:", JSON.stringify(seen));
await h.close(ctx); process.exit(0);
