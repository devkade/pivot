// Probe B: sample lane facts at 5ms around handoff / answer / revise to see if viewJob (sketch rules) ever says blocked(lane_idle_no_claim) while the lane is merely between runs.
import { configure, createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, answer, call, makeModels, LaneExt, readFacts, viewJob, sleep } from "./proto.ts";
let n = 0;
const { models, model } = makeModels((req: any) => {
  n++;
  // run 1: ask blocking (terminates). run 2 (after answer): work then claim.
  const msgs = req.messages.filter((m: any) => m.role === "user").length;
  const lastRole = req.messages.at(-1).role;
  if (msgs === 1 && lastRole === "user") return call([["ask", { text: "which?", blocking: true }]]);
  if (msgs === 2 && lastRole === "user") return call([["work", { ms: 100 }]]);
  if (lastRole === "toolResult") return call([["claim_done", { text: "done" }]]);
  return answer("?");
}, 50);
const registry = createRegistry(); registry.install(LaneExt);
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx); h.resume();
const root = await h.root(ctx, { agent: { model } });
const lane = await root.commit(async (tx) => { const c = await tx.createConversation({ ownership: { kind: "ownerless" } }); await configure(tx, c.id, { model, extensions: [LaneExt] as any }); return c.id; }, ctx);
const conv = (await h.conversation(lane, ctx))!;
const samples: string[] = [];
let stop = false; const t0 = Date.now(); let mark = "pre";
const sampler = (async () => { while (!stop) { const f = await readFacts(h, lane); samples.push(`${Date.now() - t0}ms ${mark} live=${f.live} ${viewJob({ abortRequested: false, live: f.live, ents: f.ents })} ents=${f.ents.map(e=>e.kind.slice(3)).join("+")}`); await sleep(3); } })();
mark = "handoff"; const s1 = await conv.submit({ type: "input", content: "HANDOFF", whenBusy: "steer", requestId: "job:1" } as any, ctx);
const f0 = await readFacts(h, lane); console.log(`right after handoff submit returned: live=${f0.live} view=${viewJob({ abortRequested: false, live: f0.live, ents: f0.ents })}`);
await s1.wait(ctx); mark = "post-ask(run ended)"; await sleep(100);
const f1 = await readFacts(h, lane);
const askId = f1.ents.find((e) => e.kind === "gw.ask")?.id;
mark = "answer"; const s2 = await conv.submit({ type: "input", content: "ANSWER", whenBusy: "steer", requestId: "ans:1", entry: { kind: "gw.answer", data: { ask: askId, text: "A" } } } as any, ctx);
const f2 = await readFacts(h, lane); console.log(`right after answer submit returned: live=${f2.live} view=${viewJob({ abortRequested: false, live: f2.live, ents: f2.ents })}`);
await s2.wait(ctx); mark = "end"; await sleep(100); stop = true; await sampler;
const bad = samples.filter((s) => s.includes("lane_idle_no_claim"));
console.log("total samples", samples.length, "false blocked(lane_idle_no_claim) samples:", bad.length);
console.log(bad.slice(0, 6).join("\n"));
const f3 = await readFacts(h, lane); console.log("final entries:", f3.ents.map((e) => e.kind).join(","), "model calls", n);
await h.close(ctx);
