// Experiment 6 (open question 1): does the lane tombstone (configure model:null) hold
//   (a) after close + reopen (new Harness on the same SQLite file),
//   (b) when the host re-opens the root with an agent model (harness.root({agent:{model}})),
//   (c) against a submit with whenBusy "steer" and a write with a model-visible entry?
import { ctx, makeModels, answer, lastText } from "./common.ts";
import { configure, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { rmSync } from "node:fs";
const path = "/tmp/spike-b/k6.sqlite"; for (const s of ["", "-wal", "-shm"]) rmSync(path + s, { force: true });
let calls = 0;
const open = async () => {
  const { models, model } = makeModels((req) => { calls++; return answer(`ran: ${lastText(req).text.slice(0, 20)}`); }, 50);
  const h = await Harness.open(await openNodeSqliteStorage(path), { models, registry: createRegistry() }, ctx);
  const root = await h.root(ctx, { agent: { model } }); h.resume();
  return { h, root, model };
};
let { h, root, model } = await open();
const lane = await root.commit(async (tx) => { const c = await tx.createConversation({ ownership: { kind: "ownerless" } }); await configure(tx, c.id, { model }); return c.id; }, ctx);
const conv = (await h.conversation(lane, ctx))!;
const r0: any = await (await conv.submit({ type: "input", content: "before tombstone" }, ctx)).wait(ctx); console.log('before tombstone:', r0.status, r0.reason ?? '');
const before = calls;
await root.commit(async (tx) => { await configure(tx, lane, { model: null }); }, ctx);
const r1: any = await (await conv.submit({ type: "input", content: "after tombstone" }, ctx)).wait(ctx);
await h.close(ctx);
({ h, root } = await open());                    // (a)+(b): reopen, root re-acquired WITH an agent model
const conv2 = (await h.conversation(lane, ctx))!;
const r2: any = await (await conv2.submit({ type: "input", content: "after reopen", whenBusy: "steer" }, ctx)).wait(ctx);
const w: any = await (await conv2.submit({ type: "write", entry: { kind: "gw.note", data: { x: 1 }, model: [{ role: "user", content: "visible write", timestamp: 0 }] } as any }, ctx)).wait(ctx);
const r3: any = await (await conv2.submit({ type: "input", content: "after write" }, ctx)).wait(ctx);
console.log(JSON.stringify({ modelCallsBeforeTombstone: before, afterTombstone: `${r1.status}/${r1.reason}`, afterReopenSteer: `${r2.status}/${r2.reason}`, visibleWrite: w.status, afterWrite: `${r3.status}/${r3.reason}`, modelCallsAfterTombstone: calls - before }));
await h.close(ctx);
