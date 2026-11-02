// F4 proof: never merge inputs of different threads (steer only within the SAME thread, followUp across threads) + thread-keyed Outbound ids as a safety net.
import { ctx, call, answer, makeModels, Type, sleep } from "./gw.ts";
import { lastText } from "./exp-ref/common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await sleep(700); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async (req) => { const l = lastText(req); return l.text.startsWith("T1") ? call([["slow", {}]]) : answer("answer to: " + req.messages.filter((m: any) => m.role === "user").map((m: any) => JSON.stringify(m.content).slice(2, 4)).join("+")); }, 80);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();

type Msg = { id: string; thread: string; text: string };
const threadOfEntry = async (id: number) => (await root.entries({ minEntryId: id, maxEntryId: id } as any, 1, undefined, ctx)).items[0]?.data?.thread as string | undefined;
/** INGRESS rule (design): steer iff a run is live AND every input of that run is from this thread; otherwise followUp. Reads only Durable (pi.live + submissions). */
async function modeFor(m: Msg): Promise<"steer" | "followUp"> {
  const live: any = ((await root.viewState(ctx)) as any).value.docs["pi.live"]?.run;
  if (!live) return "followUp";
  for (const sid of live.inputs) {
    const rec: any = await (await h.submission(sid, ctx))!.status(ctx);
    if ((await threadOfEntry(rec.entry)) !== m.thread) return "followUp";
  }
  return "steer";
}
const submitUser = async (m: Msg, force?: "steer") =>
  root.submit({ type: "input", content: m.text, requestId: "in:" + m.id, whenBusy: force ?? (await modeFor(m)), entry: { kind: "gw.user", data: { thread: m.thread } } }, ctx);

/** EGRESS: for every settled input, Outbound{ id: `${answer}@${thread}`, to: thread }. */
async function egress(subs: any[]) {
  const out: { id: string; to: string }[] = [];
  for (const s of subs) { const st: any = await s.wait(ctx); if (st.status !== "done") continue; const th = await threadOfEntry(st.entry); out.push({ id: `${st.answer}@${th}`, to: th! }); }
  return out;
}
const show = (o: { id: string; to: string }[]) => o.map((x) => `${x.to}:${x.id}`).join("  ");

console.log("--- (a) T1 running a tool, then input from a DIFFERENT thread (t2) and a third (t3)");
const a1 = await submitUser({ id: "a1", thread: "t1", text: "T1 q" }); await sleep(200);
const a2 = await submitUser({ id: "a2", thread: "t2", text: "T2 q" }); const a3 = await submitUser({ id: "a3", thread: "t3", text: "T3 q" });
const outA = await egress([a1, a2, a3]);
console.log("outbound:", show(outA), "| distinct answer ids:", new Set(outA.map((o) => o.id.split("@")[0])).size === 3);

console.log("--- (b) same thread twice while running: steer joins (one answer, one outbound id, same thread => correct)");
const b1 = await submitUser({ id: "b1", thread: "t4", text: "T1 first" }); await sleep(200);
const b2 = await submitUser({ id: "b2", thread: "t4", text: "second same thread" });
const outB = await egress([b1, b2]);
console.log("outbound:", show(outB), "| unique ids:", new Set(outB.map((o) => o.id)).size);

console.log("--- (c) residual race: a cross-thread steer slips in anyway (rule bypassed) => shared answer entry, but thread-keyed ids keep both deliveries");
const c1 = await submitUser({ id: "c1", thread: "t5", text: "T1 first" }); await sleep(200);
const c2 = await submitUser({ id: "c2", thread: "t6", text: "forced" }, "steer");
const outC = await egress([c1, c2]);
console.log("outbound:", show(outC), "| same answer entry:", new Set(outC.map((o) => o.id.split("@")[0])).size === 1, "| unique outbound ids:", new Set(outC.map((o) => o.id)).size);
await h.close(ctx); process.exit(0);
