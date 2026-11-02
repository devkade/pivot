// Minimal prototype of the sketch: lane tools, viewJob rules (as written), job step machine (setup/handoff/watch/verify/finish/abort).
import { configure, createRegistry, defineExtension, defineTask, defineTool, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ctx, makeModels, answer, call, Type } from "./common.ts";
export { ctx, answer, call, makeModels, Type };
export const log: string[] = [];
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(f: () => Promise<boolean> | boolean, ms = 8000) { const e = Date.now() + ms; while (Date.now() < e) { if (await f()) return true; await sleep(15); } return false; }

const app = (kind: string, term: boolean, extra?: (a: any) => any) => defineTool({ name: kind, description: kind, parameters: Type.Object({ text: Type.Optional(Type.String()), blocking: Type.Optional(Type.Boolean()) }), replay: "safe",
  execute: async (a: any, api: any, c: any) => {
    await api.commit(async (tx: any) => tx.appendEntry(api.conversationId, { kind: kind === "claim_done" ? "gw.claim" : "gw." + kind, data: { call: api.callId, text: a.text ?? "", blocking: !!a.blocking } }), c);
    return { output: [{ type: "text", text: kind + " ok" }], control: term && (kind !== "ask" || a.blocking) ? { terminate: true } : undefined };
  } });
export const slowWork = defineTool({ name: "work", description: "work", parameters: Type.Object({ ms: Type.Optional(Type.Number()) }), replay: "safe",
  execute: async (a: any) => { await sleep(a.ms ?? 200); return { output: [{ type: "text", text: "worked" }] }; } });
export const LaneExt = defineExtension({ name: "gw.lane", tools: [app("ask", true), app("progress", false), app("claim_done", true), slowWork] });

export async function readFacts(h: Harness, lane: ConversationId) {
  const conv = (await h.conversation(lane, ctx))!;
  const st: any = await conv.viewState(ctx);
  const docs = st.value.docs;
  const ents: any[] = st.value.entries;
  return { live: !!docs["pi.live"]?.run, inbox: docs["pi.inbox"], ents: ents.filter((e) => String(e.kind).startsWith("gw.")), all: ents };
}
// viewJob exactly per sketch rule order (subset: no parked/unknown/error)
export function viewJob(f: { outcome?: string; abortRequested: boolean; live: boolean; ents: any[] }) {
  if (f.outcome === "aborted" || f.abortRequested) return "cancelled";
  if (f.outcome === "completed") return "done";
  const asks = f.ents.filter((e) => e.kind === "gw.ask"); const answers = new Set(f.ents.filter((e) => e.kind === "gw.answer").map((e) => e.data.ask));
  const open = asks.filter((a) => !answers.has(a.id));
  const lastClaim = f.ents.findLast((e) => e.kind === "gw.claim"); const lastVer = f.ents.findLast((e) => e.kind === "gw.verify");
  if (open.some((a) => a.data.blocking)) return "blocked(needs_answer)";
  if (lastClaim && (!lastVer || lastVer.id < lastClaim.id)) return "verifying";
  if (lastVer && !lastVer.data.pass && !f.ents.some((e) => e.id > lastVer.id && e.kind !== "gw.verify")) return "not_done";
  if (open.length) return "awaiting_answer";
  if (!f.live && !lastClaim) return "blocked(lane_idle_no_claim)";
  return "running";
}

// ---- job task per sketch ----
export type Step = { phase: "setup" } | { phase: "handoff"; lane: ConversationId } | { phase: "watch"; lane: ConversationId } | { phase: "verify"; lane: ConversationId; claim: string } | { phase: "finish"; lane: ConversationId; claim: string };
export const leadReports: string[] = [];
export const hooks: { beforeDone?: () => Promise<void>; beforeFinishCommit?: () => Promise<void>; beforeVerify?: () => Promise<void>; afterDone?: () => Promise<void>; onTick?: (v: string) => void } = {};
export const opts = { poll: 40, laneModel: null as any, leadOf: null as any, verifyOk: () => true };
export const states: string[] = [];
export const Job = defineTask<{ key: string }, Step, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "setup" }),
  phases: {
    setup: async (job, rt, c) => rt.commit(async (tx) => {
      const ex = (await tx.scanConversations({ ownerTaskId: job.id }, 1)).items[0];
      const lane = ex?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: job.id } })).id;
      await configure(tx, lane, { model: opts.laneModel, extensions: [LaneExt, ...((opts as any).extra ?? [])] as any });
      return { status: "running", checkpoint: { phase: "handoff", lane } };
    }, c),
    handoff: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane;
      await (await rt.conversation(lane, c))!.submit({ type: "input", content: "HANDOFF", whenBusy: "steer", requestId: `job:${job.id}`, entry: { kind: "gw.handoff", data: {} } } as any, c);
      await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch", lane } }), c);
    },
    watch: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane as ConversationId;
      const h = (rt as any).harness; // not available; use opts.h
      const hh: Harness = (opts as any).h;
      const f = await readFacts(hh, lane);
      const v = viewJob({ abortRequested: false, live: f.live, ents: f.ents });
      hooks.onTick?.(v);
      const claim = f.ents.findLast((e) => e.kind === "gw.claim"); const ver = f.ents.findLast((e) => e.kind === "gw.verify");
      if (claim && (!ver || ver.id < claim.id)) { await rt.commit(() => ({ status: "running", checkpoint: { phase: "verify", lane, claim: claim.id } }), c); return; }
      await rt.commit(() => ({ status: "sleeping", until: rt.now() + opts.poll, checkpoint: { phase: "watch", lane } }), c);
    },
    verify: async (job, rt, c) => {
      const cp = job.state.checkpoint as any; await hooks.beforeVerify?.();
      const pass = opts.verifyOk();
      await rt.commit(async (tx) => { await tx.appendEntry(cp.lane, { kind: "gw.verify", data: { claim: cp.claim, pass, results: [] } }); return { status: "running", checkpoint: { phase: pass ? "finish" : "watch", lane: cp.lane, claim: cp.claim } }; }, c);
    },
    finish: async (job, rt, c) => {
      const cp = job.state.checkpoint as any;
      const lead = opts.leadOf as any;
      await hooks.beforeDone?.();
      await lead.submit({ type: "write", requestId: `done:${job.id}`, entry: { kind: "gw.report", data: { k: "done", key: job.input.key }, model: [{ role: "user", content: "done", timestamp: 0 }] } } as any, c); leadReports.push("done");
      await hooks.afterDone?.();
      await lead.submit({ type: "write", requestId: `res:${job.id}`, entry: { kind: "gw.report", data: { k: "result", key: job.input.key }, model: [{ role: "user", content: "result", timestamp: 0 }] } } as any, c); leadReports.push("result");
      await hooks.beforeFinishCommit?.();
      await rt.commit(async (tx) => { await configure(tx, cp.lane, { model: null }); return { status: "terminal", outcome: { status: "completed" } }; }, c);
    },
  },
  abort: async (j, rt, c) => {
    const lane = (j.state.checkpoint as any).lane;
    await (opts.leadOf as any).submit({ type: "write", requestId: `cancelled:${j.id}`, entry: { kind: "gw.report", data: { k: "cancelled", key: j.input.key }, model: [{ role: "user", content: "cancelled", timestamp: 0 }] } } as any, c); leadReports.push("cancelled");
    return rt.commit(async (tx) => { if (lane) await configure(tx, lane, { model: null }); return { status: "terminal", outcome: { status: "aborted" } }; }, c);
  },
});
export const GwExt = defineExtension({ name: "gw.job", tasks: [Job] });
export async function boot(route: any, n = 100, extra: any[] = []) {
  (opts as any).extra = extra;
  const { models, model, faux } = makeModels(route, n);
  const registry = createRegistry(); registry.install(GwExt); registry.install(LaneExt); for (const x of extra) registry.install(x);
  const h = await Harness.open(process.env.DB ? await openNodeSqliteStorage(process.env.DB) : new MemoryStorage(), { models, registry }, ctx);
  const lead = await h.root(ctx, { agent: { model } }); h.resume();
  (opts as any).h = h; opts.laneModel = model; opts.leadOf = lead;
  return { h, lead, model };
}
export const hand = (lead: any, key: string) => lead.commit(async (tx: any) => tx.createTask(Job, { key }, { ownership: { kind: "conversation" }, background: true }), ctx);
