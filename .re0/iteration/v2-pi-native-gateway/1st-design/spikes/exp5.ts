// Experiment 5: Lead busy; user inputs submitted with whenBusy "steer". (a) run is a final text answer (no tool round), (b) run is in a tool round.
import { ctx, call, answer, lastText, makeModels, Type } from "./common.ts";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
const seen: string[] = [];
const slowTool = defineTool({ name: "slow", description: "slow", parameters: Type.Object({}), replay: "safe",
  execute: async () => { await new Promise((r) => setTimeout(r, 800)); return { output: [{ type: "text", text: "slow done" }] }; } });
const { models, model } = makeModels(async (req) => {
  const msgs = req.messages.filter((m: any) => m.role === "user").map((m: any) => (typeof m.content === "string" ? m.content : m.content.map((p: any) => p.text ?? "").join("")));
  const l = lastText(req);
  seen.push(`${l.role}:${l.text.slice(0, 25)} | users=${msgs.length}`);
  if (l.text.startsWith("A-LONG")) { await new Promise((r) => setTimeout(r, 800)); return answer("long answer A"); }
  if (l.text.startsWith("B-TOOL")) return call([["slow", {}]]);
  return answer(`reply to: ${l.text.slice(0, 25)}`);
}, 50);
const registry = createRegistry(); registry.install(defineExtension({ name: "t", tools: [slowTool] }));
async function scenario(first: string) {
  const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model } }); h.resume();
  seen.length = 0;
  const a = await root.submit({ type: "input", content: first, whenBusy: "steer" }, ctx);
  await new Promise((r) => setTimeout(r, 200));
  const b = await root.submit({ type: "input", content: "STEER new info from user", whenBusy: "steer" }, ctx);
  const sa: any = await a.wait(ctx), sb: any = await b.wait(ctx);
  console.log(JSON.stringify({ first, firstSettled: sa.status, steerSettled: sb.status, sameAnswer: sa.answer === sb.answer, modelRequests: seen }));
  await h.close(ctx);
}
await scenario("A-LONG final answer without tools");
await scenario("B-TOOL run in a tool round");
