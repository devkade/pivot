// S0 확인 (6)(7)(8): Ticket = task 하나 + task 문서
// (6) 끝난 task의 task 문서를 읽을 수 있나 (재시작 후 포함), 끝난 뒤에도 쓸 수 있나
// (7) 끝난 Ticket을 되살릴 때: 같은 task를 다시 돌릴 수 있나, Executor 대화를 이어 쓸 수 있나
// (8) 열린 Ticket 목록을 scanTasks / taskGraph로 대신할 수 있나
// 덤: Ticket task를 밖에서 completed로 끝내는 방법(latch 자식 task를 abort해 깨우기)
import { createRegistry, defineDoc, defineExtension, defineTask, Harness, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { rmSync } from "node:fs";
import { ctx, makeModels, answer, lastText } from "./common.ts";

const FAR = 10 * 365 * 24 * 3600_000;
type TicketInfo = { origin: string; channel: string; ended: null | { outcome: string; at: number }; revived: number };
const TicketDoc = defineDoc<TicketInfo>({
  kind: "pivot.ticket-info", version: 1, scope: "task",
  initial: () => ({ origin: "", channel: "", ended: null, revived: 0 }),
  checkpointWhen: () => false,
});

const Latch = defineTask<null, { phase: "wait" }, null>({
  name: "pivot.latch", version: 1, initial: () => ({ phase: "wait" }),
  phases: { wait: (_t, rt, c) => rt.sleepUntil(rt.now() + FAR, { phase: "wait" }, c) },
  abort: (_t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});

type TState = { phase: "start" } | { phase: "settle"; lane: ConversationId; latch: TaskId };
const Ticket = defineTask<{ brief: string }, TState, { outcome: string }>({
  name: "pivot.ticket", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    start: async (t, rt, c) => {
      await rt.commit(async (tx) => {
        const lane = (await tx.createConversation({ ownership: { kind: "task", taskId: t.id } })).id;
        const latch = await tx.createTask(Latch, null, { ownership: { kind: "task", taskId: t.id } });
        return { status: "waiting", on: [latch], policy: "allSettled", checkpoint: { phase: "settle", lane, latch } };
      }, c);
      const lane = ((await rt.getTask(t.id, c)) as any).state.checkpoint.lane;
      const conv = (await rt.conversation(lane, c))!;
      await conv.submit({ type: "input", content: `TASK ${t.input.brief}`, requestId: `assign:${t.id}` }, c);
    },
    settle: async (t, rt, c) => {
      await rt.commit(async (tx) => {
        const info = await tx.doc(TicketDoc, t.id);
        return { status: "terminal", outcome: { status: "completed", result: { outcome: info.ended?.outcome ?? "unknown" } } };
      }, c);
    },
  },
  abort: (_t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});
const Pivot = defineExtension({ name: "pivot", tasks: [Ticket, Latch] });

const DB = "/tmp/spike-b/k10.sqlite";
rmSync(DB, { force: true }); rmSync(DB + "-wal", { force: true }); rmSync(DB + "-shm", { force: true });
const laneSeen: string[] = [];
async function open() {
  const { models, model } = makeModels((req) => { const l = lastText(req); laneSeen.push(l.text.slice(0, 30)); return answer(`ok: ${l.text.slice(0, 20)}`); }, 200);
  const registry = createRegistry(); registry.install(Pivot);
  const h = await Harness.open(await openNodeSqliteStorage(DB), { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model } });
  h.resume();
  return { h, root };
}
const log = (k: string, v: unknown) => console.log(k.padEnd(44), JSON.stringify(v));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let { h, root } = await open();

// createTicket: task + task 문서를 한 commit에
const [t1, t2] = await root.commit(async (tx) => {
  const a = await tx.createTask(Ticket, { brief: "papers" }, { ownership: { kind: "conversation", conversationId: root.id }, background: true });
  const b = await tx.createTask(Ticket, { brief: "bots" }, { ownership: { kind: "conversation", conversationId: root.id }, background: true });
  Object.assign(await tx.doc(TicketDoc, a), { origin: "discord:msg41", channel: "th-1" });
  Object.assign(await tx.doc(TicketDoc, b), { origin: "discord:msg50", channel: "th-2" });
  return [a, b];
}, ctx);
await sleep(300);

// (8) 열린 Ticket 목록
const scanOpen = () => root.commit(async (tx) => {
  const page = await tx.scanTasks({ kind: "pivot.ticket" }, 100);
  return page.items.map((r: any) => ({ id: r.id, status: r.state.status }));
}, ctx);
log("(8) scanTasks kind=pivot.ticket, 둘 다 열림", await scanOpen());
const graphTickets = async () => { const g = await h.taskGraph(ctx); const v: any = g.value; const out = Object.values(v.tasks).filter((n: any) => n.kind === "pivot.ticket").map((n: any) => ({ id: n.id, status: n.state.status })); (g as any).dispose?.(); return out; };
log("(8) taskGraph의 pivot.ticket", await graphTickets());
log("lane이 받은 과제", laneSeen);

// report(ready) 흉내: 문서에 결과 기록 → latch abort로 Ticket task 깨우기
const lane1 = ((await h.getTask(t1, ctx)) as any).state.checkpoint.lane as ConversationId;
const latch1 = ((await h.getTask(t1, ctx)) as any).state.checkpoint.latch as TaskId;
await root.commit(async (tx) => { (await tx.doc(TicketDoc, t1)).ended = { outcome: "completed", at: Date.now() }; }, ctx);
log("latch abort", await h.abortTask(latch1, ctx));
const settled = await h.waitForTask(t1 as TaskId<{ outcome: string }>, ctx);
log("덤: T1 결과 (latch로 깨워 completed)", settled);

// (8) 끝난 뒤 목록
log("(8) scanTasks 전체 (T1 끝난 뒤)", await scanOpen());
log("(8) scanTasks status=terminal 필터", await root.commit(async (tx) => (await tx.scanTasks({ kind: "pivot.ticket", status: "terminal" }, 100)).items.map((r: any) => r.id), ctx));
log("(8) taskGraph (T1 끝난 뒤)", await graphTickets());

// (6) 끝난 task의 문서 읽기 / 쓰기
log("(6) 끝난 T1 문서 읽기", await h.snapshot(TicketDoc, t1, ctx));
let writeErr: string | null = null;
try { await root.commit(async (tx) => { (await tx.doc(TicketDoc, t1)).revived += 1; }, ctx); } catch (e: any) { writeErr = String(e?.message ?? e).slice(0, 160); }
log("(6) 끝난 T1 문서 쓰기", writeErr ?? "ok");

// (7) 끝난 Ticket의 Executor 대화를 이어 쓰기
const before = laneSeen.length;
const conv1 = await h.conversation(lane1, ctx);
let subErr: string | null = null;
try {
  const s = await conv1!.submit({ type: "input", content: "FOLLOWUP table please", requestId: "revive:1" }, ctx);
  const w = await s.wait(ctx); log("(7) 끝난 task 소유 대화에 submit", w.status);
} catch (e: any) { subErr = String(e?.message ?? e).slice(0, 160); }
if (subErr) log("(7) submit 오류", subErr);
log("(7) 그 대화가 모델을 다시 불렀나", laneSeen.slice(before));
log("(7) 대화 소유자 기록", (await root.commit((tx) => tx.conversation(lane1), ctx) as any)?.ownership ?? (await root.commit((tx) => tx.conversation(lane1), ctx) as any)?.owner);
let retryErr: string | null = null;
try { await h.retryTask(t1, ctx); } catch (e: any) { retryErr = String(e?.message ?? e).slice(0, 120); }
log("(7) 끝난 task retryTask", retryErr ?? "no error (no-op?)");
log("(7) retry 뒤 T1 상태", ((await h.getTask(t1, ctx)) as any)?.state?.status);

// (6) 재시작 뒤
await h.close(ctx);
({ h, root } = await open());
log("(6) 재시작 뒤 끝난 T1 문서", await h.snapshot(TicketDoc, t1, ctx));
log("(6) 재시작 뒤 열린 T2 문서", await h.snapshot(TicketDoc, t2, ctx));
log("(8) 재시작 뒤 scanTasks", await scanOpen());
log("(8) 재시작 뒤 taskGraph", await graphTickets());
await h.close(ctx);
