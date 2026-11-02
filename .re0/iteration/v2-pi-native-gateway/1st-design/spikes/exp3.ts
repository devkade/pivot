// Experiment 3: job task watching its lane for a long time. Kill -9 repeatedly; observe restarts, parking, duplicate notes.
// VARIANT=inphase : the watch phase waits in memory (no commit while idle)
// VARIANT=sleep   : the watch phase commits status "sleeping" between polls
import { createRegistry, defineExtension, defineTask, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ctx, makeModels, answer, lastText } from "./common.ts";
const VARIANT = process.env.VARIANT ?? "inphase";
type S = { phase: "setup" } | { phase: "handoff"; lane: ConversationId } | { phase: "watch"; lane: ConversationId; cursor: string | null };
const Job = defineTask<{ brief: string }, S, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "setup" }),
  phases: {
    setup: async (job, rt, c) => rt.commit(async (tx) => {
      const ex = (await tx.scanConversations({ ownerTaskId: job.id }, 1)).items[0];
      const lane = ex?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: job.id } })).id;
      return { status: "running", checkpoint: { phase: "handoff", lane } };
    }, c),
    handoff: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane;
      await (await rt.conversation(lane, c))!.submit({ type: "input", content: "HANDOFF", requestId: `job:${job.id}` }, c);
      await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch", lane, cursor: null } }), c);
    },
    watch: async (job, rt, c) => {
      const cp = job.state.checkpoint as Extract<S, { phase: "watch" }>;
      for (;;) {
        const view = await rt.context(cp.lane, c);
        const fresh = view.entries.filter((e: any) => e.kind === "pi.assistant" && (cp.cursor === null || e.id > cp.cursor));
        if (fresh.length > 0) {
          const last = fresh[fresh.length - 1]!;
          await rt.commit(async (tx) => {
            await tx.appendEntry(rt.conversationId, { kind: "gw.note", data: { job: job.id, entry: last.id, text: "lane progress" } });
            return { status: "running", checkpoint: { ...cp, cursor: last.id } };
          }, c);
          return; // next invocation continues from the new checkpoint
        }
        if (VARIANT === "sleep") { await rt.commit(() => ({ status: "sleeping", until: rt.now() + 150, checkpoint: cp }), c); return; }
        await new Promise((r) => setTimeout(r, 150));
        if (rt.signal.aborted) return;
      }
    },
  },
  abort: (_j, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});
const Gw = defineExtension({ name: "gw", tasks: [Job] });
async function open(path: string) {
  const { models, model } = makeModels((req) => answer(`lane: ${lastText(req).text.slice(0, 20)}`), 50);
  const registry = createRegistry(); registry.install(Gw);
  const h = await Harness.open(await openNodeSqliteStorage(path), { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model } });
  return { h, root };
}
const [mode, path] = [process.argv[2], process.argv[3]!];
if (mode === "start") {
  const { h, root } = await open(path); h.resume();
  const id = await root.commit(async (tx) => tx.createTask(Job, { brief: "x" }, { ownership: { kind: "conversation" }, background: true }), ctx);
  console.log("job", id);
  await new Promise((r) => setTimeout(r, 1500)); // let the lane answer and the note be written; job then idles in watch
  process.kill(process.pid, "SIGKILL");
} else if (mode === "cycle") {
  const { h } = await open(path); h.resume();
  await new Promise((r) => setTimeout(r, 600)); // job is mid-watch (inphase: running, no state change)
  process.kill(process.pid, "SIGKILL");
} else {
  const { h, root } = await open(path);
  const insp: any = await h.inspect(ctx);
  console.log("live tasks:", insp.tasks.map((t: any) => `${t.record.name ?? t.record.task ?? Object.keys(t.record).join("/")}:${t.record.state.status} restarts=${t.record.restarts ?? 0} ${JSON.stringify(t.state)}`).join(" | "));
  const notes = (await root.entries({}, 200, undefined, ctx)).items.filter((e: any) => e.kind === "gw.note");
  console.log("gw.note entries in Lead:", notes.length);
  await h.close(ctx);
}
