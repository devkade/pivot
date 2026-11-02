// Prototype of the ROUND-5 fixed job step (pi-durable 1.4.0 + faux). Mirrors sketch.ts sections 2 and 5.
// Fix summary: viewJob "epoch" rule (F6,F7); verify phase SEALS in one commit guarded IN-TX by lane quiescence (F5,F6);
// seal is the single linearisation point against abort (F1); done = ONE Lead wake derived from the sealed checkpoint (F1).
import { configure, createRegistry, defineExtension, defineTask, defineTool, Harness, InboxDoc, LiveDoc, type ConversationId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, makeModels, answer, call, Type } from "./common.ts";
export { ctx, answer, call, makeModels, Type };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(f: () => Promise<boolean> | boolean, ms = 8000) { const e = Date.now() + ms; while (Date.now() < e) { if (await f()) return true; await sleep(15); } return false; }

// ---- lane tools (same as baseline) ----
const DOWN = new Set(["gw.handoff", "gw.revise", "gw.answer"]);
const laneTool = (name: string, kind: string, term: boolean) => defineTool({ name, description: name, parameters: Type.Object({ text: Type.Optional(Type.String()), blocking: Type.Optional(Type.Boolean()) }), replay: "safe",
  execute: async (a: any, api: any, c: any) => {
    await api.commit(async (tx: any) => tx.appendEntry(api.conversationId, { kind, data: { call: api.callId, text: a.text ?? "", blocking: !!a.blocking } }), c);
    return { output: [{ type: "text", text: name + " ok" }], control: term && (name !== "ask" || a.blocking) ? { terminate: true } : undefined };
  } });
export const events: string[] = [];
let T0 = Date.now();
export const resetClock = () => { T0 = Date.now(); events.length = 0; };
export const stamp = (s: string) => events.push(`${String(Date.now() - T0).padStart(5)}ms ${s}`);
export const work = defineTool({ name: "work", description: "work", parameters: Type.Object({ ms: Type.Optional(Type.Number()) }), replay: "safe",
  execute: async (a: any) => { await sleep(a.ms ?? 200); stamp("lane tool `work` EXECUTED"); return { output: [{ type: "text", text: "worked" }] }; } });
export const LaneExt = defineExtension({ name: "gw.lane", tools: [laneTool("ask", "gw.ask", true), laneTool("progress", "gw.progress", false), laneTool("claim_done", "gw.claim", true), work] });

// ---- facts + view (pure rules) ----
export type Facts = { outcome?: string; abortRequested: boolean; sealed: boolean; live: boolean; queuedDown: boolean; ents: any[] };
export async function readFacts(h: Harness, lane: ConversationId): Promise<Facts & { all: any[] }> {
  const conv = (await h.conversation(lane, ctx))!;
  const st: any = await conv.viewState(ctx);
  const docs = st.value.docs; const all: any[] = st.value.entries;
  const queuedDown = (docs["pi.inbox"]?.items ?? []).some((i: any) => DOWN.has(i.entry?.kind));
  return { outcome: undefined, abortRequested: false, sealed: false, live: !!docs["pi.live"]?.run, queuedDown, ents: all.filter((e) => String(e.kind).startsWith("gw.")), all };
}
export function viewJob(f: Facts): string {
  if (f.outcome === "aborted") return "cancelled";
  if (f.outcome === "completed" || f.sealed) return "done";       // SEALED beats abortRequested: the seal commit is the decision
  if (f.abortRequested) return "cancelled";
  const idx = (k: (e: any) => boolean) => f.ents.findLastIndex(k);
  const lastDown = idx((e) => DOWN.has(e.kind)), lastClaim = idx((e) => e.kind === "gw.claim");
  const answered = new Set(f.ents.filter((e) => e.kind === "gw.answer").map((e) => e.data.ask));
  const open = f.ents.filter((e) => e.kind === "gw.ask" && !answered.has(e.id));
  if (open.some((a) => a.data.blocking)) return "blocked(needs_answer)";
  const claimIsCurrent = lastClaim > lastDown && !f.queuedDown;           // F6: a claim older than the last Down entry is STALE
  if (claimIsCurrent) {
    const ver = f.ents.findLast((e, i) => e.kind === "gw.verify" && i > lastClaim);
    return !ver ? "verifying" : ver.data.pass ? "verifying" : "not_done";
  }
  if (f.live || f.queuedDown) return "running";
  if (open.length) return "awaiting_answer";
  return "blocked(lane_idle_no_claim)";                                   // F7: "no claim SINCE the last Down", not "no claim anywhere"
}

// ---- in-tx quiescence guard: the ONLY thing that makes seal atomic w.r.t. lane submissions/runs ----
export async function quiescent(tx: any, lane: ConversationId, claimId: string): Promise<boolean> {
  if ((await tx.doc(LiveDoc, lane)).run) return false;                    // a lane run is in flight
  if ((await tx.doc(InboxDoc, lane)).items.length > 0) return false;      // a revise/answer is queued
  const page = await tx.scanEntries({ conversationId: lane, minEntryId: claimId, order: "ascending" }, 100);
  return page.items.every((e: any) => e.id === claimId || !String(e.kind).startsWith("gw.") || e.kind === "gw.verify");   // nothing newer than the claim
}

// ---- job task ----
export const opts = { poll: 40, laneModel: null as any, lead: null as any, h: null as Harness | null, verifyOk: () => true, extra: [] as any[], laneSetup: null as null | ((tx: any, lane: ConversationId) => Promise<void>) };
export const hooks: { beforeSeal?: () => Promise<void>; afterSeal?: () => Promise<void>; beforeVerify?: () => Promise<void> } = {};
export const wakes: string[] = [];
type Cp = { phase: string; lane: ConversationId; claim?: string; result?: { summary: string; outputs: string[] } };
const wake = (rt: any, c: any, id: string, kind: string, text: string) =>
  opts.lead.submit({ type: "input", whenBusy: "followUp", requestId: `${kind}:${id}`, content: text, entry: { kind: "gw.wake", data: { kind, job: id, text } } } as any, c).then(() => { wakes.push(kind); });
async function closeOut(job: any, rt: any, c: any) {                      // completed path; idempotent (requestId), shared by announce phase AND abort handler
  const cp = job.state.checkpoint as Cp;
  await wake(rt, c, job.id, "done", `JOB ${job.input.key} DONE (verified). result: ${cp.result?.summary}`);
  await rt.commit(() => ({ status: "terminal", outcome: { status: "completed" } }), c);
}
export const Job = defineTask<{ key: string }, any, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "setup" }),
  phases: {
    setup: async (job, rt, c) => rt.commit(async (tx) => {
      const ex = (await tx.scanConversations({ ownerTaskId: job.id }, 1)).items[0];
      const lane = ex?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: job.id } })).id;
      await configure(tx, lane, { model: opts.laneModel, extensions: [LaneExt, ...opts.extra] as any });
      await opts.laneSetup?.(tx, lane);
      return { status: "running", checkpoint: { phase: "handoff", lane } };
    }, c),
    handoff: async (job, rt, c) => {
      const lane = (job.state.checkpoint as Cp).lane;
      await (await rt.conversation(lane, c))!.submit({ type: "input", content: "HANDOFF", whenBusy: "steer", requestId: `job:${job.id}`, entry: { kind: "gw.handoff", data: {} } } as any, c);
      await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch", lane } }), c);
    },
    watch: async (job, rt, c) => {
      const lane = (job.state.checkpoint as Cp).lane; const f = await readFacts(opts.h!, lane);
      const claimIdx = f.ents.findLastIndex((e) => e.kind === "gw.claim"), downIdx = f.ents.findLastIndex((e) => DOWN.has(e.kind));
      const claim = f.ents[claimIdx];
      const unverified = claim && claimIdx > downIdx && !f.queuedDown && !f.live && !f.ents.some((e, i) => e.kind === "gw.verify" && i > claimIdx);
      if (unverified) return rt.commit(() => ({ status: "running", checkpoint: { phase: "verify", lane, claim: claim.id } }), c);
      await rt.commit(() => ({ status: "sleeping", until: rt.now() + opts.poll, checkpoint: { phase: "watch", lane } }), c);
    },
    verify: async (job, rt, c) => {
      const cp = job.state.checkpoint as Cp; await hooks.beforeVerify?.();
      const pass = opts.verifyOk();                                       // (outside commit: reads files)
      const claimEntry = (await readFacts(opts.h!, cp.lane)).ents.find((e) => e.id === cp.claim);
      await hooks.beforeSeal?.();
      await rt.commit(async (tx) => {
        if (!(await quiescent(tx, cp.lane, cp.claim!))) { stamp(`seal REFUSED for claim ${cp.claim} (lane not quiescent or claim stale)`); return { status: "running", checkpoint: { phase: "watch", lane: cp.lane } }; }   // verified a STALE/live claim: discard, no write
        await tx.appendEntry(cp.lane, { kind: "gw.verify", data: { claim: cp.claim, pass, results: [] } });
        if (!pass) return { status: "running", checkpoint: { phase: "watch", lane: cp.lane } };         // fail -> Lead decides (wake from view)
        await configure(tx, cp.lane, { model: null });                                                 // tombstone INSIDE the seal commit
        return { status: "running", checkpoint: { phase: "announce", lane: cp.lane, claim: cp.claim, result: { summary: claimEntry?.data?.text ?? "", outputs: [] } } };
      }, c);
      await hooks.afterSeal?.();
    },
    announce: async (job, rt, c) => closeOut(job, rt, c),
  },
  abort: async (j, rt, c) => {
    const cp = j.state.checkpoint as Cp;
    if (cp.phase === "announce") return closeOut(j, rt, c);               // sealed before the abort mark: the job IS done; finish it, never "cancelled"
    await opts.lead.submit({ type: "write", requestId: `cancelled:${j.id}`, entry: { kind: "gw.report", data: { k: "cancelled", key: j.input.key }, model: [{ role: "user", content: `JOB ${j.input.key} CANCELLED`, timestamp: 0 }] } } as any, c); wakes.push("cancelled");
    return rt.commit(async (tx) => { if (cp.lane) await configure(tx, cp.lane, { model: null }); return { status: "terminal", outcome: { status: "aborted" } }; }, c);
  },
});
export const GwExt = defineExtension({ name: "gw.job", tasks: [Job] });
export async function boot(route: any, leadRoute?: any, n = 100) {
  const { models, model, faux } = makeModels((req: any) => (req.__lead ? leadRoute(req) : route(req)), n);
  const registry = createRegistry(); registry.install(GwExt); registry.install(LaneExt);
  const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const lead = await h.root(ctx, { agent: { model } }); h.resume();
  opts.h = h; opts.laneModel = model; opts.lead = lead;
  return { h, lead, model };
}
export const hand = (lead: any, key: string) => lead.commit(async (tx: any) => tx.createTask(Job, { key }, { ownership: { kind: "conversation" }, background: true }), ctx);
export const leadKinds = async (lead: any) => (await lead.entries({ order: "ascending" }, 100, undefined, ctx)).items.filter((e: any) => String(e.kind).startsWith("gw.")).map((e: any) => `${e.kind}:${e.data?.kind ?? e.data?.k ?? ""}`);
