// Prototype of the ROUND-5 FIXED design steps on pi-durable 1.4.0 + faux provider. Not the product code: just enough of
// lane tools / viewJob / job step machine / cancel_job / egress routing to demonstrate F1,F4,F5,F6,F7 fixes.
import { configure, createRegistry, defineExtension, defineTask, defineTool, Harness, InboxDoc, LiveDoc, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, makeModels, answer, call, lastText, Type } from "./common.ts";
export { ctx, answer, call, lastText, Type };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(f: () => Promise<boolean> | boolean, ms = 8000) { const e = Date.now() + ms; while (Date.now() < e) { if (await f()) return true; await sleep(15); } return false; }
export const T0 = Date.now();
export const ev: string[] = [];                                   // proof timeline
export const note = (s: string) => ev.push(`+${String(Date.now() - T0).padStart(4)}ms ${s}`);

/* ---------- lane tools (each only appends a typed entry; ask/claim_done terminate) ---------- */
const tool = (name: string, kind: string, term: boolean) => defineTool({ name, description: name, replay: "safe",
  parameters: Type.Object({ text: Type.Optional(Type.String()), blocking: Type.Optional(Type.Boolean()) }),
  execute: async (a: any, api: any, c: any) => {
    await api.commit(async (tx: any) => tx.appendEntry(api.conversationId, { kind, data: { call: api.callId, text: a.text ?? "", blocking: !!a.blocking } }), c);
    return { output: [{ type: "text", text: name + " ok" }], control: term && (name !== "ask" || a.blocking) ? { terminate: true } : undefined };
  } });
export const work = defineTool({ name: "work", description: "work", parameters: Type.Object({ ms: Type.Optional(Type.Number()), tag: Type.Optional(Type.String()) }), replay: "safe",
  execute: async (a: any) => { await sleep(a.ms ?? 200); note(`lane tool work(${a.tag ?? ""}) EXECUTED`); return { output: [{ type: "text", text: "worked" }] }; } });
export const LaneExt = defineExtension({ name: "gw.lane", tools: [tool("ask", "gw.ask", true), tool("progress", "gw.progress", false), tool("claim_done", "gw.claim", true), work] });

/* ---------- facts + FIXED viewJob (pure) ---------- */
export type Facts = { outcome?: string; abortRequested?: boolean; busy: boolean; ents: any[] };
const DOWN = new Set(["gw.handoff", "gw.revise", "gw.answer"]);
/** busy = lane has a live run OR queued inbox items. A claim is FRESH only if no Down entry (handoff/revise/answer) is newer. */
export function viewJob(f: Facts): string {
  if (f.outcome === "aborted" || f.abortRequested) return "cancelled";
  const lastDown = f.ents.findLast((e) => DOWN.has(e.kind));
  const after = (e: any) => !lastDown || e.id > lastDown.id;
  const fresh = f.ents.findLast((e) => e.kind === "gw.claim" && after(e));
  const ver = fresh && f.ents.findLast((e) => e.kind === "gw.verify" && e.data.claim === fresh.id);
  if (f.outcome === "completed" || (ver && ver.data.pass)) return "done";
  const answered = new Set(f.ents.filter((e) => e.kind === "gw.answer").map((e) => e.data.ask));
  const open = f.ents.filter((e) => e.kind === "gw.ask" && !answered.has(e.id));
  if (open.some((a) => a.data.blocking)) return "blocked(needs_answer)";
  if (ver && !ver.data.pass) return "not_done";
  if (fresh) return f.busy ? "running" : "verifying";          // claimed but lane still working => still running
  if (open.length) return "awaiting_answer";
  if (!f.busy) return "blocked(lane_idle_no_claim)";          // F7: "no FRESH claim", not "no claim anywhere"
  return "running";
}
export async function readFacts(h: Harness, lane: ConversationId) {
  const st: any = await (await (await h.conversation(lane, ctx))!.viewState(ctx));
  const docs = st.value.docs; const all: any[] = st.value.entries;
  const busy = !!docs["pi.live"]?.run || (docs["pi.inbox"]?.items?.length ?? 0) > 0;
  return { busy, ents: all.filter((e) => String(e.kind).startsWith("gw.")), all };
}

/* ---------- job task ---------- */
export type Step = { phase: "setup" } | { phase: "handoff"; lane: ConversationId } | { phase: "watch"; lane: ConversationId }
  | { phase: "verify"; lane: ConversationId; claim: string } | { phase: "announce"; lane: ConversationId; result: string };
export const hooks: { duringVerify?: () => Promise<void>; beforeDecision?: () => Promise<void>; afterDecision?: () => Promise<void>; afterWake?: () => Promise<void> } = {};
export const opts: any = { poll: 40, verifyOk: () => true, h: null, laneModel: null, thread: "t-origin" };

/** The wake the Lead receives when a job is VERIFIED done. The Lead tells the user "done" first, then the result. requestId is deterministic. */
async function wakeLeadDone(job: any, rt: any, c: any, lane: ConversationId, result: string) {
  const lead = (await rt.conversation(rt.conversationId, c))!;
  await lead.submit({ type: "input", whenBusy: "followUp", requestId: `done:${job.id}`,
    content: `JOB_DONE key=${job.input.key}. Verified by the gateway. Tell the user it is done in one short sentence FIRST, then give the result. Result: ${result}`,
    entry: { kind: "gw.report", data: { k: "done", key: job.input.key, thread: opts.thread, req: `done:${job.id}` } } } as any, c);
  note(`wake JOB_DONE submitted for ${job.input.key}`);
}
export const Job = defineTask<{ key: string }, Step, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "setup" }),
  phases: {
    setup: async (job, rt, c) => rt.commit(async (tx) => {
      const ex = (await tx.scanConversations({ ownerTaskId: job.id }, 1)).items[0];
      const lane = ex?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: job.id } })).id;
      await configure(tx, lane, { model: opts.laneModel, extensions: [LaneExt] as any });
      return { status: "running", checkpoint: { phase: "handoff", lane } };
    }, c),
    handoff: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane;
      await (await rt.conversation(lane, c))!.submit({ type: "input", content: "HANDOFF", whenBusy: "steer", requestId: `job:${job.id}`, entry: { kind: "gw.handoff", data: {} } } as any, c);
      await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch", lane } }), c);
    },
    watch: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane as ConversationId;
      const f = await readFacts(opts.h, lane);
      const v = viewJob({ busy: f.busy, ents: f.ents });
      if (v === "verifying") {                                   // fresh claim AND lane quiet: only then is the claim verifiable
        const claim = f.ents.findLast((e) => e.kind === "gw.claim");
        await rt.commit(() => ({ status: "running", checkpoint: { phase: "verify", lane, claim: claim.id } }), c); return;
      }
      await rt.commit(() => ({ status: "sleeping", until: rt.now() + opts.poll, checkpoint: { phase: "watch", lane } }), c);
    },
    verify: async (job, rt, c) => {
      const cp = job.state.checkpoint as any;
      const pass = opts.verifyOk(); await hooks.duringVerify?.();         // deterministic file check happens here (outside any commit)
      await hooks.beforeDecision?.();
      // DECISION COMMIT: the only place a job becomes "done". Guard + verdict + lane freeze are ONE commit.
      // Durable rejects this commit if the task carries an abort mark => cancel and done can never both win.
      const next = await rt.commit(async (tx) => {
        const live: any = await tx.doc(LiveDoc, cp.lane); const inbox: any = await tx.doc(InboxDoc, cp.lane);
        const downs = (await tx.scanEntries({ conversationId: cp.lane, minEntryId: cp.claim, order: "ascending" } as any, 200)).items
          .filter((e) => e.id > cp.claim && DOWN.has(e.kind));
        if (live.run || inbox.items.length > 0 || downs.length > 0) { note(`GUARD discarded stale verdict (live=${!!live.run} queued=${inbox.items.length} downAfterClaim=${downs.length})`); return { status: "running", checkpoint: { phase: "watch", lane: cp.lane } }; } // stale: discard, nothing written
        await tx.appendEntry(cp.lane, { kind: "gw.verify", data: { claim: cp.claim, pass, results: [] } });
        if (!pass) return { status: "running", checkpoint: { phase: "watch", lane: cp.lane } };
        await configure(tx, cp.lane, { model: null });                       // tombstone is safe: lane is quiet, guarded in this very commit
        return { status: "running", checkpoint: { phase: "announce", lane: cp.lane, result: "RESULT-TEXT" } };
      }, c);
      void next; note("decision commit applied");
      await hooks.afterDecision?.();
    },
    announce: async (job, rt, c) => {
      const cp = job.state.checkpoint as any;
      await wakeLeadDone(job, rt, c, cp.lane, cp.result);
      await hooks.afterWake?.();
      await rt.commit(async () => ({ status: "terminal", outcome: { status: "completed" } }), c);
      note("job terminal: completed");
    },
  },
  // Abort handler. Ran after Durable aborted owned work bottom-up (lane run included). If the decision commit already happened
  // (phase announce) the verdict stands: finish the announce and end COMPLETED. Otherwise cancel: nothing was announced.
  abort: async (j, rt, c) => {
    const cp = j.state.checkpoint as any;
    if (cp?.phase === "announce") {
      await wakeLeadDone(j, rt, c, cp.lane, cp.result);
      return rt.commit(async () => ({ status: "terminal", outcome: { status: "completed" } }), c);
    }
    return rt.commit(async (tx) => { if (cp?.lane) await configure(tx, cp.lane, { model: null }); return { status: "terminal", outcome: { status: "aborted" } }; }, c);
  },
});
export const GwExt = defineExtension({ name: "gw.job", tasks: [Job] });

/** Lead tool body for cancel_job: abort, then WAIT for the terminal outcome and report what really happened. */
export async function cancelJob(h: Harness, id: TaskId): Promise<"cancelled" | "too_late_completed"> {
  await h.abortTask(id, ctx);
  const t: any = await h.waitForTask(id, ctx);
  return t.state.outcome.status === "completed" ? "too_late_completed" : "cancelled";
}

export async function boot(route: any, extraTools: any[] = []) {
  const { models, model } = makeModels(route, 200);
  const registry = createRegistry(); registry.install(GwExt); registry.install(LaneExt);
  const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  const lead = await h.root(ctx, { agent: { model } }); h.resume();
  opts.h = h; opts.laneModel = model;
  return { h, lead, model };
}
export const hand = (lead: any, key: string) => lead.commit(async (tx: any) => tx.createTask(Job, { key }, { ownership: { kind: "conversation" }, background: true }), ctx);
export const leadLog = async (lead: any) => (await lead.entries({ order: "ascending" }, 200, undefined, ctx)).items
  .filter((e: any) => e.kind === "gw.report" || e.kind === "pi.assistant").map((e: any) => e.kind === "gw.report" ? `WAKE(${e.data.k})` : "LEAD-ANSWER");
export const taskOutcome = async (h: Harness, id: any) => JSON.stringify(((await h.getTask(id, ctx)) as any).state.outcome ?? (await h.getTask(id, ctx) as any).state.status);
/* ---------- egress routing (F4): pure over settled submissions ---------- */
export type Out = { id: string; to?: string; text: string };
/** Egress pump step. Sources: Lead entries of kind gw.user / gw.report (wake) carry {thread, req}; the submission (by requestId) says which entry answered them. */
export async function routeAnswers(lead: any, h: Harness, alreadySent = new Set<string>()): Promise<Out[]> {
  const ents = (await lead.entries({ order: "ascending" }, 500, undefined, ctx)).items as any[];
  const byId = new Map<string, any>(ents.map((e) => [e.id, e]));
  const byAnswer = new Map<string, Set<string>>();
  for (const e of ents) {
    if (!(e.kind === "gw.user" || e.kind === "gw.report") || !e.data?.thread || !e.data?.req) continue;
    const s: any = await lead.commit(async (tx: any) => tx.submissionByRequest(lead.id, e.data.req), ctx);
    if (!s || s.status !== "done") continue;                       // unsettled / unanswered: nothing to deliver yet
    (byAnswer.get(s.answer) ?? byAnswer.set(s.answer, new Set()).get(s.answer)!).add(e.data.thread);
  }
  const outs: Out[] = [];
  for (const [ans, threads] of byAnswer) { const a = byId.get(ans);
    const text = (a?.model ?? []).flatMap((m: any) => (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }])).filter((p: any) => p.type === "text").map((p: any) => p.text).join("");
    for (const th of [...threads].sort()) outs.push({ id: `${ans}@${th}`, to: th, text }); }   // Outbound.id = <answerEntry>@<thread>
  return outs.filter((o) => !alreadySent.has(o.id));
}
