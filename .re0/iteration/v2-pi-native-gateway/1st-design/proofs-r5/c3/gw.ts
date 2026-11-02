// Prototype of the r5c3 FIXED design steps (not the whole gateway): lane tools, Lead-side request tools, pure viewJob,
// ONE ordered job path (close -> announce -> terminal), single-writer-of-Down job, thread-aware ingress, thread-keyed egress ids.
// pi-durable 1.4.0 + faux provider. Used by p1..p5.
import { configure, createRegistry, defineExtension, defineTask, defineTool, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ctx, makeModels, answer, call, Type } from "./common.ts";
export { ctx, answer, call, makeModels, Type };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(f: () => Promise<boolean> | boolean, ms = 8000) { const e = Date.now() + ms; while (Date.now() < e) { if (await f()) return true; await sleep(15); } return false; }

export const hooks: { afterVerify?: () => Promise<void>; afterClose?: () => Promise<void>; onSideEffect?: (n: string) => void } = {};
export const opts: any = { poll: 40, verifyOk: () => true, laneModel: null, lead: null, h: null, extra: [] as any[] };
export const events: string[] = [];

/* ---------- lane tools: only append gw.* entries (Up) ---------- */
const up = (name: string, kind: string, terminate: (a: any) => boolean) => defineTool({
  name, description: name, parameters: Type.Object({ text: Type.Optional(Type.String()), blocking: Type.Optional(Type.Boolean()) }), replay: "safe",
  execute: async (a: any, api: any, c: any) => {
    await api.commit(async (tx: any) => {
      const seen = (await tx.scanEntries({ conversationId: api.conversationId, order: "descending" }, 50)).items.some((e: any) => e.kind === kind && e.data?.call === api.callId);
      if (!seen) await tx.appendEntry(api.conversationId, { kind, data: { call: api.callId, text: a.text ?? "", blocking: !!a.blocking } });
    }, c);
    return { output: [{ type: "text", text: name + " ok" }], control: terminate(a) ? { terminate: true } : undefined };
  } });
export const work = defineTool({ name: "work", description: "work", parameters: Type.Object({ ms: Type.Optional(Type.Number()) }), replay: "safe",
  execute: async (a: any, _api: any, c: any) => {
    const end = Date.now() + (a.ms ?? 200);
    while (Date.now() < end) { if (c.abortSignal?.aborted) throw new Error("aborted"); await sleep(10); }
    return { output: [{ type: "text", text: "worked" }] };
  } });
export const sideEffect = defineTool({ name: "side_effect", description: "x", parameters: Type.Object({}), replay: "safe",
  execute: async () => { hooks.onSideEffect?.("side_effect EXECUTED"); events.push("lane tool side_effect EXECUTED"); return { output: [{ type: "text", text: "ok" }] }; } });
export const LaneExt = defineExtension({ name: "gw.lane", tools: [up("ask", "gw.ask", (a) => !!a.blocking), up("progress", "gw.progress", () => false), up("claim_done", "gw.claim", () => true), work, sideEffect] });

/* ---------- Lead-side request path: ONE commit, guarded by the close entry (F1/F6) ---------- */
export const DOWN = new Set(["gw.handoff", "gw.revise", "gw.answer"]);
export async function requestDown(lane: ConversationId, type: "revise" | "answer", text: string, call: string, rt: { commit: any }): Promise<"accepted" | "already_ended"> {
  return rt.commit(async (tx: any) => {
    const recent = (await tx.scanEntries({ conversationId: lane, order: "descending" }, 200)).items;
    if (recent.some((e: any) => e.kind === "gw.close")) return "already_ended";
    if (!recent.some((e: any) => e.kind === "gw.req" && e.data.call === call)) await tx.appendEntry(lane, { kind: "gw.req", data: { type, text, call } });
    return "accepted";
  }, ctx);
}

/* ---------- pure view (F6/F7 rules) ---------- */
export type Facts = { outcome?: string; abortRequested: boolean; idle: boolean; ents: any[] };
export function viewJob(f: Facts): { state: string; why?: string } {
  const close = f.ents.findLast((e) => e.kind === "gw.close");
  if (close) return { state: close.data.outcome };                              // absorbing: terminal state decided by the close entry only
  if (f.abortRequested) return { state: "cancelled" };
  const placed = new Set(f.ents.filter((e) => DOWN.has(e.kind) && e.data.req !== undefined).map((e) => e.data.req));
  const reqPending = f.ents.some((e) => e.kind === "gw.req" && !placed.has(e.id));
  const lastDown = f.ents.findLast((e) => DOWN.has(e.kind))?.id ?? 0;
  const answered = new Set(f.ents.filter((e) => e.kind === "gw.answer").map((e) => e.data.ask));
  const open = f.ents.filter((e) => e.kind === "gw.ask" && !answered.has(e.id));
  const claim = f.ents.findLast((e) => e.kind === "gw.claim" && e.id > lastDown);       // F6/F7: a claim older than the last Down is STALE
  const ver = claim && f.ents.findLast((e) => e.kind === "gw.verify" && e.data.claim === claim.id);
  if (open.some((a) => a.data.blocking)) return { state: "blocked", why: "needs_answer" };
  if (reqPending || !f.idle) return { state: "running" };
  if (claim && !ver) return { state: "verifying" };
  if (claim && ver && !ver.data.pass) return { state: "not_done" };
  if (claim && ver?.data.pass) return { state: "closing" };
  if (open.length) return { state: "awaiting_answer" };
  return { state: "blocked", why: "lane_idle_no_claim" };                       // idle, no open ask, no claim SINCE the last Down
}

/* ---------- facts reader (outside commits) ---------- */
export async function readFacts(h: Harness, lane: ConversationId) {
  const conv = (await h.conversation(lane, ctx))!;
  const st: any = await conv.viewState(ctx);
  const docs = st.value.docs;
  const ents: any[] = st.value.entries;
  const idle = !docs["pi.live"]?.run && !(docs["pi.inbox"]?.items?.length);
  return { idle, ents: ents.filter((e) => String(e.kind).startsWith("gw.")), all: ents };
}

/* ---------- announce: derived ONLY from the committed gw.close entry ---------- */
export async function announce(rt: any, lead: any, jobKey: string, thread: string | undefined, close: any, c: any) {
  const text = `ENDED ${close.data.outcome} ${jobKey}${close.data.result ? " result=" + close.data.result : ""}`;
  await lead.submit({ type: "input", content: text, whenBusy: "followUp", requestId: `end:${close.id}`, entry: { kind: "gw.report", data: { kind: "ended", outcome: close.data.outcome, key: jobKey, thread, close: close.id } } } as any, c);
  events.push("announce " + close.data.outcome);
}

/* ---------- THE job: one ordered path  close -> announce -> terminal  ---------- */
type Step = { phase: "setup" } | { phase: "handoff"; lane: ConversationId } | { phase: "watch"; lane: ConversationId } | { phase: "verify"; lane: ConversationId; claim: number } | { phase: "announce"; lane: ConversationId; close: number; outcome: string };
export const Job = defineTask<{ key: string; thread?: string }, Step, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "setup" }),
  phases: {
    setup: async (job, rt, c) => rt.commit(async (tx) => {
      const ex = (await tx.scanConversations({ ownerTaskId: job.id }, 1)).items[0];
      const lane = ex?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: job.id } })).id;
      await configure(tx, lane, { model: opts.laneModel, extensions: [LaneExt, ...opts.extra] as any });
      return { status: "running", checkpoint: { phase: "handoff", lane } };
    }, c),
    handoff: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane;
      await (await rt.conversation(lane, c))!.submit({ type: "input", content: "HANDOFF", whenBusy: "steer", requestId: `job:${job.id}`, entry: { kind: "gw.handoff", data: { key: job.input.key } } } as any, c);
      await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch", lane } }), c);
    },
    watch: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane as ConversationId;
      const conv = (await rt.conversation(lane, c))!;
      const f = await readFacts(opts.h, lane);
      // the job is the ONLY writer of Down into the lane: forward each request exactly once (requestId = request entry id)
      for (const r of f.ents.filter((e) => e.kind === "gw.req")) {
        const kind = r.data.type === "revise" ? "gw.revise" : "gw.answer";
        await conv.submit({ type: "input", content: `${kind.toUpperCase()}: ${r.data.text}`, whenBusy: "steer", requestId: `down:${r.id}`, entry: { kind, data: { req: r.id, text: r.data.text } } } as any, c);
      }
      const v = viewJob({ abortRequested: false, idle: f.idle, ents: f.ents });
      events.push("tick:" + v.state + (v.why ? "(" + v.why + ")" : ""));
      if (v.state === "verifying") { const claim = f.ents.findLast((e) => e.kind === "gw.claim")!; await rt.commit(() => ({ status: "running", checkpoint: { phase: "verify", lane, claim: claim.id } }), c); return; }
      if (v.state === "closing") { await rt.commit(() => ({ status: "running", checkpoint: { phase: "verify", lane, claim: f.ents.findLast((e) => e.kind === "gw.claim")!.id } }), c); return; }
      await rt.commit(() => ({ status: "sleeping", until: rt.now() + opts.poll, checkpoint: { phase: "watch", lane } }), c);
    },
    verify: async (job, rt, c) => {
      const cp = job.state.checkpoint as any;
      const pass = opts.verifyOk();
      const f0 = await readFacts(opts.h, cp.lane);
      const have = f0.ents.find((e) => e.kind === "gw.verify" && e.data.claim === cp.claim);
      await hooks.afterVerify?.();                                                  // test hook: a Down request / cancel may arrive here
      // ONE guarded commit: (verify entry) + close entry + tombstone, refused if anything newer than the claim exists (F5/F6), or the lane is not idle
      await rt.commit(async (tx) => {
        const recent = (await tx.scanEntries({ conversationId: cp.lane, order: "descending" }, 200)).items;
        const newer = recent.some((e: any) => e.id > cp.claim && ["gw.req", "gw.revise", "gw.answer", "gw.claim", "gw.ask"].includes(e.kind));
        if (newer) return { status: "running", checkpoint: { phase: "watch", lane: cp.lane } };                              // claim is STALE: no verify entry, no close
        if (!have) await tx.appendEntry(cp.lane, { kind: "gw.verify", data: { claim: cp.claim, pass, results: [] } });       // (reads first, writes after: Tx forbids reads after the first write)
        if (!pass || newer) return { status: "running", checkpoint: { phase: "watch", lane: cp.lane } };                  // fail => Lead decides (wake elided in proto); newer => stale
        const close = await tx.appendEntry(cp.lane, { kind: "gw.close", data: { outcome: "completed", result: `claim#${cp.claim}`, claim: cp.claim } });
        await configure(tx, cp.lane, { model: null });
        return { status: "running", checkpoint: { phase: "announce", lane: cp.lane, close: close.id, outcome: "completed" } };
      }, c);
    },
    announce: async (job, rt, c) => {
      const cp = job.state.checkpoint as any;
      await hooks.afterClose?.();
      const f = await readFacts(opts.h, cp.lane);
      await announce(rt, opts.lead, job.input.key, job.input.thread, f.ents.find((e) => e.id === cp.close), c);
      await rt.commit(async () => ({ status: "terminal", outcome: { status: "completed" } }), c);
    },
  },
  /** abort handler = the SAME path: (lane already aborted bottom-up by Durable) close if not closed -> announce -> terminal. */
  abort: async (j, rt, c) => { try { return await abortPath(j, rt, c); } catch (e: any) { events.push('ABORT HANDLER THREW ' + e.message); throw e; } },
});
async function abortPath(j: any, rt: any, c: any): Promise<any> {
    const lane = ((j.state.checkpoint as any)?.lane) as ConversationId | undefined;
    let close: any;
    if (lane) {
      await rt.commit(async (tx) => {
        const recent = (await tx.scanEntries({ conversationId: lane, order: "descending" }, 200)).items;
        close = recent.find((e: any) => e.kind === "gw.close");
        if (!close) { close = await tx.appendEntry(lane, { kind: "gw.close", data: { outcome: "cancelled" } }); await configure(tx, lane, { model: null }); }
        return { status: "running", checkpoint: { phase: "announce", lane, close: close.id, outcome: close.data.outcome } };   // decision = same state; the entry IS the decided terminal state
      }, c);
    }
    if (close) await announce(rt, opts.lead, j.input.key, j.input.thread, close, c);
    return rt.commit(async () => ({ status: "terminal", outcome: { status: close?.data.outcome === "completed" ? "completed" : "aborted" } }), c);
}
export const GwExt = defineExtension({ name: "gw.job", tasks: [Job] });

export async function boot(route: any, o: { n?: number; db?: string; leadRoute?: boolean } = {}) {
  const { models, model } = makeModels(route, o.n ?? 100);
  const registry = createRegistry(); registry.install(GwExt); registry.install(LaneExt); for (const x of opts.extra) registry.install(x);
  const h = await Harness.open(o.db ? await openNodeSqliteStorage(o.db) : new MemoryStorage(), { models, registry }, ctx);
  const lead = await h.root(ctx, { agent: { model } }); h.resume();
  opts.h = h; opts.laneModel = model; opts.lead = lead;
  return { h, lead, model };
}
export const hand = (lead: any, key: string, thread = "t1") => lead.commit(async (tx: any) => tx.createTask(Job, { key, thread }, { ownership: { kind: "conversation" }, background: true }), ctx);
export const leadEnded = async (lead: any) => (await lead.entries({ order: "ascending" }, 200, undefined, ctx)).items.filter((e: any) => e.kind === "gw.report").map((e: any) => `${e.data.kind}:${e.data.outcome}`);
export const taskOf = async (h: Harness, id: any) => (await h.getTask(id, ctx)) as any;
export const laneOf = async (h: Harness, id: any) => ((await taskOf(h, id)).state.checkpoint?.lane ?? (await h.scanTasks?.({} as any, 1, undefined, ctx))) as ConversationId;
