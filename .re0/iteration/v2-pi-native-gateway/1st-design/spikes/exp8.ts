// Experiment 8: cost of N concurrent jobs that watch their lane by durable sleep-polling (rule R3).
// Each job: setup (owned lane) -> handoff (lane answers once) -> watch loop: read lane context, then commit "sleeping" for pollMs.
// Measure over a window: CPU, commits, SQLite growth, event-loop lag, and Lead chat latency while jobs poll.
import { ctx, makeModels, answer } from "./common.ts";
import { configure, createRegistry, defineExtension, defineTask, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { rmSync, statSync, existsSync } from "node:fs";
const N = Number(process.argv[2] ?? 10), POLL = Number(process.argv[3] ?? 1000), WINDOW = Number(process.argv[4] ?? 15000);
const path = `/tmp/spike-b/k8-${N}-${POLL}.sqlite`; for (const s of ["", "-wal", "-shm"]) rmSync(path + s, { force: true });
let polls = 0;
type S = { phase: "setup" } | { phase: "handoff"; lane: ConversationId } | { phase: "watch"; lane: ConversationId };
const { models, model } = makeModels(() => answer("ok"), 100000);
const Job = defineTask<null, S, null>({ name: "gw.job", version: 1, initial: () => ({ phase: "setup" }), phases: {
  setup: async (j, rt, c) => rt.commit(async (tx) => { const l = (await tx.createConversation({ ownership: { kind: "task", taskId: j.id } })).id; await configure(tx, l, { model }); return { status: "running", checkpoint: { phase: "handoff", lane: l } }; }, c),
  handoff: async (j, rt, c) => { const lane = (j.state.checkpoint as any).lane; await (await rt.conversation(lane, c))!.submit({ type: "input", content: "go", requestId: `job:${j.id}` }, c); await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch", lane } }), c); },
  watch: async (j, rt, c) => { const cp = j.state.checkpoint as any; await rt.context(cp.lane, c); polls++; await rt.commit(() => ({ status: "sleeping", until: rt.now() + POLL, checkpoint: cp }), c); },
}, abort: (_j, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c) });
const registry = createRegistry(); registry.install(defineExtension({ name: "gw", tasks: [Job] }));
const h = await Harness.open(await openNodeSqliteStorage(path), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } }); h.resume();
for (let i = 0; i < N; i++) await root.commit(async (tx) => tx.createTask(Job, null, { ownership: { kind: "conversation" }, background: true }), ctx);
await new Promise((r) => setTimeout(r, 2000)); // warm-up: setup + handoff + first polls
const size = () => ["", "-wal"].reduce((a, s) => a + (existsSync(path + s) ? statSync(path + s).size : 0), 0);
const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
const p0 = polls, s0 = size(), cpu0 = process.cpuUsage(), t0 = Date.now();
const chat: number[] = [];
const chatter = (async () => { while (Date.now() - t0 < WINDOW - 500) { const a = Date.now(); await (await root.submit({ type: "input", content: "hi" }, ctx)).wait(ctx); chat.push(Date.now() - a); await new Promise((r) => setTimeout(r, 1000)); } })();
await new Promise((r) => setTimeout(r, WINDOW)); await chatter;
const sec = (Date.now() - t0) / 1000, cpu = process.cpuUsage(cpu0); lag.disable();
chat.sort((a, b) => a - b);
console.log(JSON.stringify({ jobs: N, pollMs: POLL, pollsPerSec: +((polls - p0) / sec).toFixed(1), cpuPct: +(((cpu.user + cpu.system) / 1e3 / (sec * 1000)) * 100).toFixed(1),
  dbGrowthKBperMin: +(((size() - s0) / 1024) / sec * 60).toFixed(0), loopLagP99ms: +(lag.percentile(99) / 1e6).toFixed(1),
  leadReplyMs_p50: chat[Math.floor(chat.length / 2)], leadReplyMs_max: chat[chat.length - 1] }));
await h.close(ctx);
const { DatabaseSync } = await import("node:sqlite"); const db = new DatabaseSync(path); db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); const pc: any = db.prepare("PRAGMA page_count").get(); const ps: any = db.prepare("PRAGMA page_size").get(); const tables: any[] = db.prepare("select name from sqlite_master where type='table'").all(); const counts: Record<string, number> = {}; for (const t of tables) counts[t.name] = (db.prepare(`select count(*) c from "${t.name}"`).get() as any).c; db.close();
console.log(JSON.stringify({ dbMB: +((pc.page_count * ps.page_size) / 1048576).toFixed(2), rows: counts }));
process.exit(0);
