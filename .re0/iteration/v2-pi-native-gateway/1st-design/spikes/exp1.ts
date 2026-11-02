// Experiment 1: does ToolControl.terminate end the run (a) alone, (b) mixed with a non-terminating call in the same round?
import { createRegistry, defineExtension, defineTool, Harness, LiveDoc } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, Type, makeModels, call, answer, lastText } from "./common.ts";

const ask = defineTool({
  name: "ask", description: "ask", parameters: Type.Object({ text: Type.String(), blocking: Type.Boolean() }), replay: "safe",
  execute: async (a) => ({ output: [{ type: "text", text: `asked: ${a.text}` }], control: { terminate: a.blocking } }),
});
const progress = defineTool({
  name: "progress", description: "progress", parameters: Type.Object({ note: Type.String() }), replay: "safe",
  execute: async (a) => ({ output: [{ type: "text", text: `noted ${a.note}` }] }),
});
const Lane = defineExtension({ name: "lane", tools: [ask, progress] });

async function run(label: string, firstRound: [string, Record<string, unknown>][]) {
  let afterTools = 0;
  const { models, faux, model } = makeModels((req) => {
    const l = lastText(req);
    if (l.role === "toolResult") { afterTools++; return answer("continued after tools"); }
    return call(firstRound);
  });
  const registry = createRegistry(); registry.install(Lane);
  const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model } });
  const sub = await root.submit({ type: "input", content: "go" }, ctx);
  const settled: any = await sub.wait(ctx);
  const live = await h.snapshot(LiveDoc, root.id, ctx);
  console.log(JSON.stringify({ label, settled: settled.status, reason: settled.reason, modelCalls: faux.state.callCount, requestsAfterToolResults: afterTools, liveRunDefined: live?.run !== undefined }));
  await h.close(ctx);
}
await run("a: [ask(blocking)] alone", [["ask", { text: "which paper?", blocking: true }]]);
await run("b: [ask(blocking), progress] mixed", [["ask", { text: "which paper?", blocking: true }], ["progress", { note: "read 1/3" }]]);
await run("c: [ask(blocking), ask(blocking)] both terminate", [["ask", { text: "q1", blocking: true }], ["ask", { text: "q2", blocking: true }]]);
await run("d: [ask(non-blocking)]", [["ask", { text: "q", blocking: false }]]);
