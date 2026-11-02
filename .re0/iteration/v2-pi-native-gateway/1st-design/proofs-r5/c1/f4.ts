// F4 proof. Adapted from repros/a2/f3.ts. Two gw.user inputs from different threads are steered into ONE run => one answer EntryId.
// Fix (egress rule, no Durable change): group settled gw.user submissions by `answer`; deliver once PER DISTINCT THREAD; Outbound.id = `${answer}@${thread}`.
import { ctx, call, answer, lastText, makeModels, Type } from "./common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const slow = defineTool({ name: "slow", description: "s", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await new Promise((r) => setTimeout(r, 800)); return { output: [{ type: "text", text: "ok" }] }; } });
const { models, model } = makeModels(async (req) => lastText(req).text.startsWith("T1") ? call([["slow", {}]]) : answer("single answer covering both"), 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slow] }));
const storage = new MemoryStorage();
const h = await Harness.open(storage, { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const inp = (t: string, thread: string, id: string) => root.submit({ type: "input", content: t, requestId: id, whenBusy: "steer", entry: { kind: "gw.user", data: { thread } } }, ctx);
const a = await inp("T1 question from thread 1", "t1", "in:m1");
await new Promise((r) => setTimeout(r, 200));
const b = await inp("T2 question from thread 2", "t2", "in:m2");
await a.wait(ctx); await b.wait(ctx);

// ---- the egress rule under test (this is the shape of egress.ts `routeAnswers`) ----
type Outbound = { id: string; to: string; text: string };
async function routeAnswers(leadId: any, afterSubmission?: string): Promise<Outbound[]> {
  const conv = (await h.conversation(leadId, ctx))!;
  const entries = new Map<string, any>(); for (const e of (await conv.entries({ order: "ascending" }, 200, undefined, ctx)).items) entries.set(String(e.id), e);
  const subs = (await storage.scanSubmissions({ conversationId: leadId, status: "done" }, 100, undefined, ctx)).items.filter((s: any) => s.type === "input");
  const threadsByAnswer = new Map<string, Set<string>>();
  for (const s of subs as any[]) {
    const input = entries.get(String(s.entry)); if (input?.kind !== "gw.user") continue;
    const set = threadsByAnswer.get(String(s.answer)) ?? new Set<string>(); set.add(input.data.thread); threadsByAnswer.set(String(s.answer), set);
  }
  const out: Outbound[] = [];
  for (const [ans, threads] of threadsByAnswer) for (const t of [...threads].sort()) out.push({ id: `${ans}@${t}`, to: t, text: textOf(entries.get(ans)) });
  return out;
}
const textOf = (e: any) => JSON.stringify(e?.model ?? e?.data ?? e?.message ?? "").slice(0, 70);
const sa: any = await a.wait(ctx), sb: any = await b.wait(ctx);
console.log("baseline fact : sameAnswerEntryId =", sa.answer === sb.answer, "(answer " + sa.answer + ")");
const outs = await routeAnswers(root.id);
console.log("Outbound[]    :", JSON.stringify(outs.map((o) => ({ id: o.id, to: o.to }))));
console.log("intent        : one outbound per thread, distinct ids, nothing dropped by id-dedupe =>", new Set(outs.map((o) => o.id)).size === 2 && outs.map((o) => o.to).join() === "t1,t2");
await h.close(ctx); process.exit(0);
