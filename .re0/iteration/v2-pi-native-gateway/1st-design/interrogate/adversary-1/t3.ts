// Probe: what does viewJob's "live" fact (docs["pi.live"].run defined) say (a) right after handoff submit returns, (b) after kill/reopen before the lane run restarts
import { ctx, answer, makeModels } from "./exp-ref/common.ts";
import { configure, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { rmSync } from "node:fs";
const path = "/tmp/interro-1/t3.sqlite"; for (const s of ["", "-wal", "-shm"]) rmSync(path + s, { force: true });
const live = async (conv: any) => { const v: any = await conv.context(ctx).catch(async () => null); return v; };
const mk = async () => {
  const { models, model } = makeModels(async () => { await new Promise((r) => setTimeout(r, 1500)); return answer("lane done"); }, 50);
  const h = await Harness.open(await openNodeSqliteStorage(path), { models, registry: createRegistry() }, ctx);
  const root = await h.root(ctx, { agent: { model } });
  return { h, root, model };
};
const state = async (h: any, lane: any, tag: string) => {
  const conv = (await h.conversation(lane, ctx))!;
  const st: any = await conv.viewState(ctx); const v: any = st.value ?? st.get?.() ?? st; st.dispose?.();
  console.log(tag, "live.run:", JSON.stringify(v.docs["pi.live"]?.run ?? null)?.slice(0, 60), "| inbox:", JSON.stringify(v.docs["pi.inbox"])?.slice(0, 100));
};
let { h, root, model } = await mk(); h.resume();
const lane = await root.commit(async (tx) => { const c = await tx.createConversation({ ownership: { kind: "ownerless" } }); await configure(tx, c.id, { model }); return c.id; }, ctx);
const conv = (await h.conversation(lane, ctx))!;
await conv.submit({ type: "input", content: "HANDOFF", requestId: "job:1" }, ctx);
await state(h, lane, "(a) immediately after handoff submit returned:");
await new Promise((r) => setTimeout(r, 300));
await state(h, lane, "(a2) 300ms later (run in flight):");
await h.close(ctx);
({ h, root } = await mk());   // restart, resume() NOT yet called: job tasks would be scheduled by resume(); lane run also
await state(h, lane, "(b) after reopen, before resume():");
h.resume();
await state(h, lane, "(b2) right after resume():");
await new Promise((r) => setTimeout(r, 300));
await state(h, lane, "(b3) 300ms after resume():");
await h.close(ctx); process.exit(0);
