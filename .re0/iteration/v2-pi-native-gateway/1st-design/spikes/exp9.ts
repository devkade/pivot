// Experiment 9: can a GenerationTask onYield hook catch "the Lead finished a run without calling send" and nudge it once?
// Also: does the nudge survive as exactly-once (memo) and does the run end after send?
import { ctx, call, answer, lastText, makeModels, Type } from "./common.ts";
import { createRegistry, defineExtension, defineTool, GenerationTask, hook, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const sent: string[] = [];
const send = defineTool({ name: "send", description: "send to user", parameters: Type.Object({ text: Type.String() }), replay: "unsafe",
  execute: async (a, api) => { sent.push(`${api.callId}:${a.text}`); return { output: [{ type: "text", text: "sent" }] }; } });
const Guard = defineExtension({ name: "send-guard", tools: [send], hooks: [hook(GenerationTask, {
  onYield: async (ans: any, api: any, c: any) => {
    const ctxView = await (api as any).memo?.("nudged", c);
    // did this run call `send`? look at the answer and, simpler, at our recorded sends since run start is out of scope here: use memo flag + sent count
    if (sent.length > 0) return undefined;
    if (ctxView) return undefined;                       // nudge only once
    await api.memo("nudged", true, c);
    return { continue: "SYSTEM: you did not send anything to the user. Call send now." };
  } })] });
let n = 0;
const { models, model } = makeModels((req) => {
  n++; const l = lastText(req);
  if (l.text.startsWith("SYSTEM: you did not send")) return call([["send", { text: "hello user (after nudge)" }]]);
  if (l.role === "toolResult") return answer("(done)");
  return answer("hello user (plain text, forgot send)");
}, 20);
const registry = createRegistry(); registry.install(Guard);
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const s: any = await (await root.submit({ type: "input", content: "hi" }, ctx)).wait(ctx);
console.log(JSON.stringify({ settled: s.status, modelCalls: n, sent }));
await h.close(ctx);
