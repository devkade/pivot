// Probe F: fan-out. Two hand_off calls with the SAME key in one Lead round (parallel tool calls), each doing "scan live jobs for key; create if none" in its own commit. Is the uniqueness/maxConcurrent check atomic?
import { createRegistry, defineTool, defineExtension, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, answer, call, makeModels, sleep, Type, Job, GwExt, opts } from "./proto.ts";
const MAX = 1;
let n = 0;
const handOff = defineTool({ name: "hand_off", description: "h", parameters: Type.Object({ key: Type.String() }), replay: "safe",
  execute: async (a: any, api: any, c: any) => {
    const r = await api.commit(async (tx: any) => {
      const live = (await tx.scanTasks({}, 1000)).items.filter((t: any) => t.kind === "gw.job" && t.state.status !== "terminal");
      if (live.some((t: any) => t.input?.key === a.key)) return "DUP";
      if (live.length >= MAX) return "FULL";
      await tx.createTask(Job, { key: a.key }, { ownership: { kind: "conversation" }, background: true }); return "created";
    }, c);
    return { output: [{ type: "text", text: r }] };
  } });
const { models, model } = makeModels((req: any) => { n++; if (n === 1) return call([["hand_off", { key: "same" }], ["hand_off", { key: "same" }], ["hand_off", { key: "other" }]]); return answer("ok"); }, 10);
const registry = createRegistry(); registry.install(GwExt); registry.install(defineExtension({ name: "lead", tools: [handOff] }));
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const lead = await h.root(ctx, { agent: { model, extensions: [defineExtension({ name: "lead", tools: [handOff] })] as any } });
opts.laneModel = null; (opts as any).h = h; opts.leadOf = lead;
await (await lead.submit({ type: "input", content: "go" }, ctx)).wait(ctx);
const tasks = (await h.inspect(ctx) as any).tasks;
const ents = (await lead.entries({}, 50, undefined, ctx)).items.filter((e: any) => e.kind === "pi.tool-result").map((e: any) => JSON.stringify(e.model ?? e.data).slice(0, 90));
console.log("tool results:", ents.join(" | "));
console.log("live gw.job tasks:", tasks.filter((t: any) => (t.record?.kind ?? t.kind) === "gw.job").length, "keys:", tasks.map((t: any) => t.record.input?.key).join(","), `(maxConcurrentJobs=${MAX}, same key twice)`);
process.exit(0);
