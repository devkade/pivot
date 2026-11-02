import { configure, createRegistry, defineExtension, defineTask, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { ctx, makeModels, answer, lastText } from "./common.ts";

export type JobState = { phase: "setup" } | { phase: "handoff"; lane: ConversationId } | { phase: "watch"; lane: ConversationId };
export const Job = defineTask<{ brief: string }, JobState, null>({
  name: "gw.job", version: 1, initial: () => ({ phase: "setup" }),
  phases: {
    setup: async (job, rt, c) => {
      await rt.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: job.id }, 1)).items[0];
        const lane = existing?.id ?? (await tx.createConversation({ ownership: { kind: "task", taskId: job.id } })).id;
        return { status: "running", checkpoint: { phase: "handoff", lane } };
      }, c);
    },
    handoff: async (job, rt, c) => {
      const lane = (job.state.checkpoint as any).lane as ConversationId;
      const conv = (await rt.conversation(lane, c))!;
      await conv.submit({ type: "input", content: `HANDOFF ${job.input.brief}`, requestId: `job:${job.id}` }, c);
      await rt.commit(() => ({ status: "sleeping", until: rt.now() + 3_600_000, checkpoint: { phase: "watch", lane } }), c);
    },
    watch: async (job, rt, c) => {
      await rt.commit(() => ({ status: "sleeping", until: rt.now() + 3_600_000, checkpoint: job.state.checkpoint as JobState }), c);
    },
  },
  abort: (j, rt, c) => rt.commit(async (tx) => {
    const lane = (j.state.checkpoint as any).lane;
    if (process.env.TOMBSTONE && lane) await configure(tx, lane, { model: null });
    return { status: "terminal", outcome: { status: "aborted" } };
  }, c),
});
export const Gw = defineExtension({ name: "gw", tasks: [Job] });

export const laneRuns: string[] = [];
export function laneModels() {
  return makeModels((req) => { const l = lastText(req); laneRuns.push(l.text.slice(0, 40)); return answer(`lane answered: ${l.text.slice(0, 30)}`); }, 200);
}
export async function openHarness(path?: string) {
  const { models, faux, model } = laneModels();
  const registry = createRegistry(); registry.install(Gw);
  const storage = path ? await openNodeSqliteStorage(path) : new MemoryStorage();
  const h = await Harness.open(storage, { models, registry }, ctx);
  const root = await h.root(ctx, { agent: { model } });
  return { h, root, faux };
}
export async function until(check: () => Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return true; await new Promise((r) => setTimeout(r, 20)); }
  return false;
}
export async function laneOf(h: Harness, jobId: any): Promise<ConversationId | undefined> {
  const t: any = await h.getTask(jobId, ctx);
  return t?.state?.checkpoint?.lane;
}
