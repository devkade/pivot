// Probe E: cancel_job (abortTask) while the lane's run is inside a foreground subagent tool call. Bottom-up cancel? Lane tombstoned? Any model call/entry after abort?
import { configure, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { boot, hand, until, sleep, ctx, call, answer, readFacts, Type, LaneExt, opts, leadReports } from "./proto.ts";
let calls: string[] = [];
const Sub = defineTool({ name: "subagent", description: "sub", parameters: Type.Object({ task: Type.String() }), replay: "safe",
  execute: async (a: any, api: any, c: any) => {
    const child = await api.commit(async (tx: any) => { const ex = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]; if (ex) return ex.id;
      const cc = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } }); await configure(tx, cc.id, { model: opts.laneModel, extensions: { remove: [Sub as any] } as any }); return cc.id; }, c);
    (globalThis as any).child = child;
    const s: any = await (await (await api.conversation(child, c))!.submit({ type: "input", content: "SUBTASK " + a.task, requestId: "sub:" + api.taskId }, c)).wait(c);
    return { output: [{ type: "text", text: s.status }] };
  } });
const SubExt = defineExtension({ name: "subext", tools: [Sub] });
const { h, lead } = await boot(async (req: any) => {
  const last = JSON.stringify(req.messages.at(-1));
  if (last.includes("SUBTASK")) { calls.push("sub-model"); await sleep(1200); calls.push("sub-model-finished"); return answer("sub result"); }
  if (last.includes("HANDOFF")) { calls.push("lane-handoff"); return call([["subagent", { task: "dig" }]]); }
  if (req.messages.at(-1).role === "toolResult") { calls.push("lane-after-sub"); return call([["claim_done", { text: "claimed after cancel?" }]]); }
  return answer("ok");
}, 100, [SubExt]);
 // register subext
let jobId: any, lane: any;
// need the lane to get the subagent extension: re-install registry is closed; use extension list on lane via opts hack
jobId = await hand(lead, "k1").catch((e: any) => { console.log("hand err", e.message); });
await sleep(400);
const t: any = await h.getTask(jobId, ctx); lane = t.state.checkpoint.lane;
console.log("before cancel: lane.live =", (await readFacts(h, lane)).live, "child =", (globalThis as any).child, "lane tools?");
console.log('abortTask ->', await h.abortTask(jobId, ctx)); await h.waitForTask(jobId, ctx);
const t2: any = await h.getTask(jobId, ctx);
const f = await readFacts(h, lane);
console.log("after abortTask resolved: job", JSON.stringify(t2.state.outcome ?? t2.state.status), "lane.live", f.live, "child.live", (await readFacts(h, (globalThis as any).child))?.live, "calls", calls.join(","));
await sleep(1500);
const f2 = await readFacts(h, lane);
console.log("1.5s later: lane entries", f2.all.map((e: any) => e.kind).join(","), "calls", calls.join(","));
await h.close(ctx);
