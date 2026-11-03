import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { Type, ctx, makeModels, call, answer } from "../common.ts";

type Reply = { threadKey: string; text: string };
let hostReplies: Reply[] = [];
let onStart: () => void = () => {};

const wait = defineTool({
  name: "wait", description: "wait 500 ms", parameters: Type.Object({ ms: Type.Number() }), replay: "safe",
  execute: async (args) => {
    onStart();
    await new Promise((r) => setTimeout(r, args.ms));
    return { output: [{ type: "text", text: "waited" }] };
  },
});
const reply = defineTool({
  name: "reply", description: "reply to one Thread",
  parameters: Type.Object({ threadKey: Type.String(), text: Type.String() }), replay: "safe",
  execute: async (args) => {
    hostReplies.push({ threadKey: args.threadKey, text: args.text });
    return { output: [{ type: "text", text: `sent to ${args.threadKey}` }] };
  },
});
const Pivot = defineExtension({ name: "pivot", tools: [wait, reply] });

const textOf = (m: any): string =>
  typeof m.content === "string"
    ? m.content
    : (m.content ?? []).map((p: any) => (p.type === "text" ? p.text : p.type === "toolCall" ? `[toolCall ${p.name} ${JSON.stringify(p.arguments)}]` : "")).join("");
const trigsIn = (msgs: any[]) => [...new Set([...JSON.stringify(msgs).matchAll(/TRIG-([AB])/g)].map((m) => m[1]))].sort();

async function scenario(label: string, whenBusy: "steer" | "followUp", mode: "text" | "reply") {
  hostReplies = [];
  const requestLog: string[] = [];
  const replied = new Set<string>();
  let waitIssued = false;
  const started = new Promise<void>((resolve) => { onStart = resolve; });

  const { models, faux, model } = makeModels((req: any) => {
    const msgs = req.messages;
    requestLog.push(`REQ ${requestLog.length + 1}: ` + msgs.map((m: any) => `${m.role}=${JSON.stringify(textOf(m).slice(0, 120))}`).join(" | "));
    if (!waitIssued) { waitIssued = true; return call([["wait", { ms: 500 }]]); }
    const seen = trigsIn(msgs);
    if (mode === "reply") {
      const fresh = seen.filter((k) => !replied.has(k));
      if (fresh.length) {
        fresh.forEach((k) => replied.add(k));
        return call(fresh.map((k) => ["reply", { threadKey: k, text: `reply to ${k}` }]));
      }
    }
    return answer(`seen: ${seen.join(",") || "none"}`);
  }, 60);

  const registry = createRegistry();
  registry.install(Pivot);
  const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model } });

  const first = await root.submit({ type: "input", content: "START" }, ctx);
  await started;
  const sA = await root.submit({
    type: "input", content: "TRIG-A: deadline moved?", requestId: "trig-A", whenBusy,
    entry: { kind: "pivot.trigger", data: { threadKey: "A", text: "TRIG-A: deadline moved?" } },
  }, ctx);
  const sB = await root.submit({
    type: "input", content: "TRIG-B: invoice ready?", requestId: "trig-B", whenBusy,
    entry: { kind: "pivot.trigger", data: { threadKey: "B", text: "TRIG-B: invoice ready?" } },
  }, ctx);
  const [rf, ra, rb] = (await Promise.all([first.wait(ctx), sA.wait(ctx), sB.wait(ctx)])) as any[];

  const page: any = await root.entries({}, 100, undefined, ctx);
  const items: any[] = [...page.items].reverse();
  const answerEntries = items.filter((e) => (e.model ?? []).some((m: any) => m.role === "assistant" && !JSON.stringify(m.content).includes('"toolCall"')));
  const answerText = (id: any) => { const e = items.find((x) => x.id === id); return e ? textOf(e.model[0]) : "?"; };
  const result = {
    label, whenBusy, mode,
    modelCalls: faux.state.callCount,
    textAnswerEntries: answerEntries.length,
    START: { status: rf.status, answer: rf.answer },
    A: { status: ra.status, answer: ra.answer, answerText: answerText(ra.answer), reason: ra.reason },
    B: { status: rb.status, answer: rb.answer, answerText: answerText(rb.answer), reason: rb.reason },
    sameAnswerEntry: ra.answer !== undefined && ra.answer === rb.answer,
    hostReplies,
  };
  console.log("RESULT " + JSON.stringify(result));
  console.log("ENTRIES\n" + items.map((e) => `${e.kind}|${(e.model ?? []).map((m: any) => `${m.role}:${textOf(m).slice(0, 70)}`).join(";")}`).join("\n"));
  console.log("REQUESTS\n" + requestLog.join("\n"));
  await h.close(ctx);
}

console.log("## Q1 steer, text answers");
await scenario("Q1 steer text", "steer", "text");
console.log("## Q2 followUp, text answers");
await scenario("Q2 followUp text", "followUp", "text");
console.log("## Q3a steer, reply tool");
await scenario("Q3a steer reply", "steer", "reply");
console.log("## Q3b followUp, reply tool");
await scenario("Q3b followUp reply", "followUp", "reply");
