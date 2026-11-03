// S0 확인: 되살리기 방식 A(기존 Executor 대화 이어 쓰기)와 B(fork)
// A1. 끝난 task가 소유한 대화에서 도는 run을 core가 conversation.abort()로 확실히 멈출 수 있나
// A2. 되살린 새 task(T1')를 abort하면 그 대화의 run이 함께 멈추나 (멈추지 않을 것으로 예상)
// B.  fork 비용: 기록 복사 여부(저장소 크기), 이어받는 기록, provider 세션 식별자, 걸린 시간
import { createRegistry, defineExtension, defineTask, defineTool, Harness, ProviderDoc, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { rmSync, statSync, existsSync } from "node:fs";
import { Type, ctx, makeModels, answer, call, lastText } from "./common.ts";

const toolLog: string[] = [];
const Slow = defineTool({
  name: "slow", description: "slow work", parameters: Type.Object({ ms: Type.Number() }),
  execute: async (args, _api, c) => {
    toolLog.push("slow:start");
    const end = Date.now() + args.ms;
    while (Date.now() < end) {
      if (c.abortSignal?.aborted) { toolLog.push("slow:aborted"); throw new Error("aborted"); }
      await new Promise((r) => setTimeout(r, 20));
    }
    toolLog.push("slow:done");
    return { output: [{ type: "text", text: "slow done" }] };
  },
});

// T1: 대화를 만들고 첫 과제를 맡긴 뒤 바로 끝나는 Ticket task (끝난 소유자 상황을 만든다)
const Ticket = defineTask<{ brief: string }, { phase: "start" } | { phase: "end"; lane: ConversationId }, { lane: ConversationId }>({
  name: "pivot.ticket", version: 1, initial: () => ({ phase: "start" }),
  phases: {
    // 같은 commit에서 소유 대화를 만들고 끝내면 "Conversation owner task N is terminal"로 faulted (첫 실행에서 확인)
    start: async (t, rt, c) => {
      await rt.commit(async (tx) => {
        const lane = (await tx.createConversation({ ownership: { kind: "task", taskId: t.id } })).id;
        return { status: "running", checkpoint: { phase: "end", lane } };
      }, c);
    },
    end: async (t, rt, c) => {
      const lane = (t.state.checkpoint as any).lane as ConversationId;
      await rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { lane } } }), c);
    },
  },
  abort: (_t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});
// T1': 되살리기 task. 기존 대화에 입력을 넣고, 오래 잠든다(열린 Ticket 흉내)
const Revive = defineTask<{ lane: ConversationId; text: string }, { phase: "go" } | { phase: "wait" }, null>({
  name: "pivot.revive", version: 1, initial: () => ({ phase: "go" }),
  phases: {
    go: async (t, rt, c) => {
      const conv = (await rt.conversation(t.input.lane, c))!;
      await conv.submit({ type: "input", content: t.input.text, requestId: `revive:${t.id}`, whenBusy: "steer" }, c);
      await rt.sleepUntil(rt.now() + 3_600_000, { phase: "wait" }, c);
    },
    wait: (_t, rt, c) => rt.sleepUntil(rt.now() + 3_600_000, { phase: "wait" }, c),
  },
  abort: (_t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});
const Pivot = defineExtension({ name: "pivot", tools: [Slow], tasks: [Ticket, Revive] });

const DB = "/tmp/spike-b/k11.sqlite";
for (const s of ["", "-wal", "-shm"]) rmSync(DB + s, { force: true });
const dbSize = () => ["", "-wal"].reduce((n, s) => n + (existsSync(DB + s) ? statSync(DB + s).size : 0), 0);
const modelCalls: string[] = [];
const { models, model } = makeModels((req) => {
  const l = lastText(req);
  modelCalls.push(`${l.role}:${l.text.slice(0, 24)}`);
  if (l.role === "user" && l.text.startsWith("SLOW")) return call([["slow", { ms: 3000 }]]);
  return answer(`ok ${l.text.slice(0, 16)}`);
}, 400);
const registry = createRegistry(); registry.install(Pivot);
const h = await Harness.open(await openNodeSqliteStorage(DB), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } });
h.resume();
const log = (k: string, v: unknown) => console.log(k.padEnd(46), JSON.stringify(v));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const own = { ownership: { kind: "conversation" as const, conversationId: root.id }, background: true };
const liveRun = async (id: ConversationId) => { const w = await (await h.conversation(id, ctx))!.watch(ctx); const v: any = w.value; await w.stop(); return { run: !!v?.docs?.["pi.live"]?.run, tools: Object.keys(v?.docs?.["pi.live"]?.tools ?? {}).length }; };

// 준비: 끝난 T1과 그 대화
const t1 = await root.commit((tx) => tx.createTask(Ticket, { brief: "papers" }, own), ctx);
const settled1: any = await h.waitForTask(t1 as TaskId<{ lane: ConversationId }>, ctx); console.log("settled shape", JSON.stringify(settled1).slice(0, 300)); const lane = (settled1.state?.outcome?.result?.lane ?? settled1.result?.lane ?? settled1.outcome?.result?.lane) as ConversationId;
log("T1 상태 / lane", [((await h.getTask(t1, ctx)) as any).state.status, lane]);

// A1. 끝난 소유자의 대화에서 긴 run → conversation.abort()
const conv = (await h.conversation(lane, ctx))!;
const sub = await conv.submit({ type: "input", content: "SLOW job 1", requestId: "a1" }, ctx);
await sleep(400);
log("A1 abort 전 run/tool", await liveRun(lane));
const t0 = Date.now();
await conv.abort(ctx);
log("A1 conversation.abort() 걸린 ms", Date.now() - t0);
log("A1 abort 뒤 run/tool", await liveRun(lane));
log("A1 submission 결과", (await sub.wait(ctx)).status);
log("A1 도구 로그", toolLog.splice(0));

// A2. 되살린 T1'가 맡긴 run → T1'만 abort
const r1 = await root.commit((tx) => tx.createTask(Revive, { lane, text: "SLOW job 2" }, own), ctx);
await sleep(400);
log("A2 T1' abort 전 run/tool", await liveRun(lane));
log("A2 abortTask(T1')", await h.abortTask(r1, ctx));
await sleep(300);
log("A2 T1' 상태", ((await h.getTask(r1, ctx)) as any).state.status);
log("A2 T1' abort 뒤 대화 run/tool", await liveRun(lane));
await sleep(3200);
log("A2 3초 뒤 도구 로그 (abort 안 됐으면 done)", toolLog.splice(0));
await conv.waitForIdle(ctx);

// B. fork 비용: 기록을 키운 뒤 fork
const big = "x".repeat(2000);
for (let i = 0; i < 200; i++) await conv.submit({ type: "write", entry: { kind: "app.note", data: { i, big } } }, ctx);
await sleep(200);
const sizeBefore = dbSize();
const parentEntries = (await conv.entries({}, 1000, undefined, ctx)).items.length;
const tf = Date.now();
const lastEntry = (await conv.entries({ order: "descending" } as any, 1, undefined, ctx)).items[0];
const fork = await conv.fork(lastEntry.id, { ownership: { kind: "ownerless" } }, ctx);
const forkMs = Date.now() - tf;
await sleep(200);
const sizeAfter = dbSize();
const forkEntries = (await fork.entries({}, 1000, undefined, ctx)).items.length;
log("B 부모 기록 수 / fork가 보는 기록 수", [parentEntries, forkEntries]);
log("B fork 걸린 ms", forkMs);
log("B 저장소 크기 bytes 전 / 후 / 차이", [sizeBefore, sizeAfter, sizeAfter - sizeBefore]);
log("B provider sessionId 같은가", (await h.snapshot(ProviderDoc, lane, ctx))?.sessionId === (await h.snapshot(ProviderDoc, fork.id, ctx))?.sessionId);
const fs = await fork.submit({ type: "input", content: "after fork", requestId: "f1" }, ctx);
log("B fork에 입력 → 결과", (await fs.wait(ctx)).status);
log("모델 호출 기록", modelCalls);
await h.close(ctx);
