// Experiment 7 (open question 2): lane tools append kind/data-only gw.* entries to their OWN conversation during their own run.
// Does the run stay well-formed (each tool call followed by its result in the next request, gw entries not in model context)?
// Round 1 has two tool calls that both append (parallel), round 2 one call, then a final answer. Also a crash-free rerun check of ordering.
import { ctx, call, answer, makeModels, Type } from "./common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const mk = (name: string, kind: string) => defineTool({ name, description: name, parameters: Type.Object({ text: Type.String() }), replay: "safe",
  execute: async (a, api, c) => {
    await new Promise((r) => setTimeout(r, name === "ask" ? 120 : 30));          // make the two parallel calls finish out of order
    const e = await api.commit(async (tx) => tx.appendEntry(api.conversationId, { kind, data: { call: api.callId, text: a.text } }), c);
    return { output: [{ type: "text", text: `${name} recorded as ${e.id}` }] };
  } });
const Lane = defineExtension({ name: "lane", tools: [mk("ask", "gw.ask"), mk("progress", "gw.progress")] });
const requests: string[] = []; let n = 0;
const { models, model } = makeModels((req: any) => {
  n++;
  requests.push(req.messages.map((m: any) => m.role === "assistant" ? `A[${m.content.filter((p: any) => p.type === "toolCall").map((p: any) => p.name + ":" + p.id).join(",")}]`
    : m.role === "toolResult" ? `R(${m.toolCallId})` : m.role === "user" ? "U" : m.role).join(" "));
  if (n === 1) return call([["ask", { text: "which?" }], ["progress", { text: "1/3" }]]);
  if (n === 2) return call([["progress", { text: "2/3" }]]);
  return answer("done");
}, 10);
const registry = createRegistry(); registry.install(Lane);
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
const s: any = await (await root.submit({ type: "input", content: "work" }, ctx)).wait(ctx);
const entries = (await root.entries({}, 100, undefined, ctx)).items.map((e: any) => `${e.id}:${e.kind}${e.data?.text ? "(" + e.data.text + ")" : ""}`);
console.log("settled:", s.status);
console.log("model requests (message roles in order):"); requests.forEach((r, i) => console.log(`  #${i + 1} ${r}`));
console.log("transcript:", entries.join("  "));
await h.close(ctx);
