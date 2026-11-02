// Probe: wake report (followUp input, requestId ask:7) withdrawn by /cancel (root.abort). Crash before /cancel's re-submit ->
// after restart the job's replay re-submits the SAME requestId. Does the Lead ever process it?
import { ctx, answer, makeModels, lastText } from "./exp-ref/common.ts";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const seen: string[] = [];
const { models, model } = makeModels(async (req) => { const t = lastText(req).text; seen.push(t.slice(0, 40)); if (t.startsWith("SLOW")) await new Promise((r) => setTimeout(r, 800)); return answer("ok " + t.slice(0, 10)); }, 50);
const h = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const slow = await root.submit({ type: "input", content: "SLOW user turn", whenBusy: "steer", requestId: "in:1" }, ctx);
await new Promise((r) => setTimeout(r, 200));
const wake = await root.submit({ type: "input", content: "WAKE ask:7 lane asks: which db?", whenBusy: "followUp", requestId: "ask:7" }, ctx);
await root.abort(ctx);
console.log("wake after /cancel:", JSON.stringify(await wake.wait(ctx)));
// --- crash window here (before /cancel re-submits with new requestId). Restarted job tick replays the same key:
const replay = await root.submit({ type: "input", content: "WAKE ask:7 lane asks: which db?", whenBusy: "followUp", requestId: "ask:7" }, ctx);
console.log("replayed same requestId:", JSON.stringify(await replay.wait(ctx)));
await new Promise((r) => setTimeout(r, 500));
console.log("lead model saw:", JSON.stringify(seen));
await h.close(ctx); process.exit(0);
