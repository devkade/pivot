import { createRegistry, defineExtension, defineTask, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { rmSync } from "node:fs";
import { ctx, makeModels, answer, lastText } from "../common.ts";

const Sleepy = defineTask<{ steps: number }, { phase: "step"; n: number }, { steps: number }>({
  name: "e3.sleepy", version: 1, initial: () => ({ phase: "step", n: 0 }),
  phases: {
    step: async (t, rt, c) => {
      const n = (t.state.checkpoint as any)?.n ?? 0;
      if (n >= t.input.steps) {
        await rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { steps: n } } }), c);
        return;
      }
      await rt.sleepUntil(rt.now() + 150, { phase: "step", n: n + 1 }, c);
    },
  },
  abort: (_t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});
const E3 = defineExtension({ name: "e3", tasks: [Sleepy] });

const log = (k: string, v: unknown) => console.log(k.padEnd(44), JSON.stringify(v));
const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timeout: ${label}`)), ms))]);
const errText = (e: any) => String(e?.message ?? e);

async function scenario(mode: "drop" | "applied") {
  const DB = `/tmp/e3-${mode}.sqlite`;
  for (const s of ["", "-wal", "-shm"]) rmSync(DB + s, { force: true });
  console.log(`\n### mode=${mode}`);

  const modelCalls: string[] = [];
  const { models, model } = makeModels((req) => {
    const l = lastText(req);
    modelCalls.push(l.text.slice(0, 24));
    return answer(`answer: ${l.text.slice(0, 16)}`);
  }, 200);
  const registry = createRegistry();
  registry.install(E3);

  const reports: any[] = [];
  const onReport = (r: any) => { reports.push(r); };

  const fail = { ok: 0, failAfter: undefined as number | undefined, failedAt: -1, failedKeys: [] as string[][] };
  const failing = (inner: any) => new Proxy(inner, {
    get(target, key) {
      if (key === "commit") {
        return async (batches: any[], receive: any, context: any) => {
          if (fail.failAfter !== undefined && fail.ok >= fail.failAfter) {
            fail.failedAt = fail.ok;
            fail.failedKeys = batches.map((b: any[]) => b.map((w: any) => Object.keys(w).join("+")));
            if (mode === "applied") await target.commit(batches, receive, context);
            throw Object.assign(new Error("disk I/O error (injected)"), { code: "SQLITE_IOERR" });
          }
          const r = await target.commit(batches, receive, context);
          fail.ok++;
          return r;
        };
      }
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });

  const h1 = await Harness.open(failing(await openNodeSqliteStorage(DB)), { models, registry, onReport }, ctx);
  const root1 = await h1.root(ctx, { agent: { model } });
  h1.resume();
  const sub1 = await root1.submit({ type: "input", content: "E3 first question", requestId: "e3-req-1" }, ctx);
  log("first submission status", (await withTimeout(sub1.wait(ctx), 15000, "first input")).status);
  const taskId = await root1.commit((tx: any) => tx.createTask(Sleepy, { steps: 4 }, { ownership: { kind: "conversation", conversationId: root1.id } }), ctx);
  fail.failAfter = fail.ok + 2;
  log("armed: fail at successful-commit count", fail.failAfter);

  const end = await withTimeout(h1.closed, 20000, "h1.closed");
  log("Q1 harness.closed", end.kind === "failed" ? { kind: end.kind, error: errText(end.error) } : { kind: end.kind });
  log("Q1 onReport", reports.map((r) => ({ kind: r.kind, error: errText(r.error) })));
  log("Q1 failed commit index / write keys", { failedAt: fail.failedAt, batches: fail.failedKeys });

  const h2 = await Harness.open(await openNodeSqliteStorage(DB), { models, registry, onReport }, ctx);
  const root2 = await h2.root(ctx, { agent: { model } });
  const atReopen = await h2.getTask(taskId, ctx);
  log("Q4 stored task state at reopen (before resume)", { status: atReopen?.state.status, checkpoint: atReopen?.state.checkpoint });
  h2.resume();

  const settled = await withTimeout(h2.waitForTask(taskId, ctx), 20000, "waitForTask after reopen");
  log("Q2 final state", { status: settled.state.status, outcome: settled.state.outcome });
  log("Q2 final task record", (await h2.getTask(taskId, ctx))?.state.status);

  const callsBefore = modelCalls.length;
  const sub2 = await root2.submit({ type: "input", content: "E3 first question", requestId: "e3-req-1" }, ctx);
  const again = await withTimeout(sub2.wait(ctx), 15000, "resubmit");
  log("Q3 submission ids [first, resubmit]", [sub1.id, sub2.id]);
  log("Q3 same submission id", sub1.id === sub2.id);
  log("Q3 resubmit status", again.status);
  log("Q3 model calls [before, after resubmit]", [callsBefore, modelCalls.length]);

  await h2.close(ctx);
}

for (const mode of ["drop", "applied"] as const) await scenario(mode);
