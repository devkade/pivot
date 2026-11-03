import { createRegistry, defineDoc, defineExtension, defineTask, defineTool, Harness, type ConversationId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createHash } from "node:crypto";
import { Type, ctx, makeModels, answer, call, lastText } from "../common.ts";

const TicketDoc = defineDoc<{ ticketId: string; origin: string }>({
  kind: "pivot.ticket-info", version: 1, scope: "task",
  initial: () => ({ ticketId: "", origin: "" }),
  checkpointWhen: () => false,
});

const Ticket = defineTask<{ brief: string; ticketId: string }, { phase: "wait" }, null>({
  name: "pivot.ticket", version: 1, initial: () => ({ phase: "wait" }),
  phases: { wait: (_t, rt, c) => rt.sleepUntil(rt.now() + 3_600_000, { phase: "wait" }, c) },
  abort: (_t, rt, c) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), c),
});

const ticketIdOf = (source: string, triggerId: string, index: number) =>
  createHash("sha256").update(`${source}:${triggerId}:${index}`).digest("hex").slice(0, 16);

async function createTicketIn(tx: any, conv: any, conversationId: ConversationId, triggerId: string, brief: string) {
  const ticketId = ticketIdOf("discord", triggerId, 0);
  for (const r of (await tx.scanTasks({ kind: "pivot.ticket" }, 1000)).items) {
    if ((await tx.doc(TicketDoc, r.id)).ticketId === ticketId) return { created: false, ticketId, id: r.id };
  }
  await conv.submit(tx, { type: "input", content: `NOTE ticket ${ticketId} ${brief}`, requestId: `ticket:${ticketId}`, whenBusy: "followUp" });
  const id = await tx.createTask(Ticket, { brief, ticketId }, { ownership: { kind: "conversation", conversationId }, background: true });
  Object.assign(await tx.doc(TicketDoc, id), { ticketId, origin: `discord:${triggerId}` });
  return { created: true, ticketId, id };
}

let rootId: ConversationId;
const CreateTicket = defineTool({
  name: "createTicket",
  description: "Create a Ticket task, its task doc and a note in the Main Session, in one commit",
  parameters: Type.Object({ triggerId: Type.String(), brief: Type.String(), fail: Type.Boolean() }),
  execute: async (args, api, c) => {
    const conv = (await api.conversation(rootId, c))!;
    const r: any = await api.commit(async (tx) => {
      const out = await createTicketIn(tx, conv, rootId, args.triggerId, args.brief);
      if (args.fail) throw new Error("injected failure after writes");
      return out;
    }, c);
    return { output: [{ type: "text", text: `ticket ${r.ticketId} created=${r.created}` }] };
  },
});

const Pivot = defineExtension({ name: "pivot", tools: [CreateTicket], tasks: [Ticket] });

const { models, model } = makeModels((req) => {
  const l = lastText(req);
  const m = /^ASK_TICKET (\S+)( FAIL)?$/.exec(l.text);
  if (l.role === "user" && m) return call([["createTicket", { triggerId: m[1], brief: `brief ${m[1]}`, fail: !!m[2] }]]);
  return answer("ok");
}, 300);

const registry = createRegistry(); registry.install(Pivot);
const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
const root = await h.root(ctx, { agent: { model } });
rootId = root.id;
h.resume();

const ticketIds = (): Promise<any[]> =>
  root.commit(async (tx: any) => (await tx.scanTasks({ kind: "pivot.ticket" }, 1000)).items.map((r: any) => r.id), ctx);
const docOf = (id: any) => h.snapshot(TicketDoc, id, ctx);
const countFor = async (ticketId: string) => {
  let n = 0;
  for (const id of await ticketIds()) if ((await docOf(id))?.ticketId === ticketId) n++;
  return n;
};
const noteCount = async () =>
  (await root.entries({}, 1000, undefined, ctx)).items.filter((e: any) => JSON.stringify(e).includes("NOTE ticket")).length;

const n0 = (await ticketIds()).length, m0 = await noteCount();
const r1 = await (await root.submit({ type: "input", content: "ASK_TICKET msg41", requestId: "q1-tool" }, ctx)).wait(ctx);
const n1 = (await ticketIds()).length, m1 = await noteCount();
const r1f = await (await root.submit({ type: "input", content: "ASK_TICKET msg99 FAIL", requestId: "q1-fail" }, ctx)).wait(ctx);
const n2 = (await ticketIds()).length, m2 = await noteCount();
console.log(`Q1 tool createTicket one commit: run=${r1.status} tasks ${n0}->${n1} notes ${m0}->${m1}; injected failure after writes: run=${r1f.status} tasks ${n1}->${n2} notes ${m1}->${m2}`);

const n0b = (await ticketIds()).length, m0b = await noteCount();
const r2 = await root.commit((tx) => createTicketIn(tx, root, root.id, "msg50", "bots"), ctx);
const n1b = (await ticketIds()).length, m1b = await noteCount();
const origin2 = (await docOf(r2.id))?.origin;
console.log(`Q2 host root.commit without tool call: created=${r2.created} tasks ${n0b}->${n1b} notes ${m0b}->${m1b} origin=${origin2}`);

const id3 = ticketIdOf("discord", "msg77", 0);
await (await root.submit({ type: "input", content: "ASK_TICKET msg77", requestId: "q3-tool" }, ctx)).wait(ctx);
const a3 = await countFor(id3);
const r3b = await root.commit((tx) => createTicketIn(tx, root, root.id, "msg77", "bots"), ctx);
const b3 = await countFor(id3);
const r3c = await root.commit((tx) => createTicketIn(tx, root, root.id, "msg77", "bots"), ctx);
const c3 = await countFor(id3);
console.log(`Q3 idempotent ticketId=${id3}: tasks after tool=${a3} after host=${b3} after re-submit=${c3} created=[${r3b.created},${r3c.created}] total pivot.ticket=${(await ticketIds()).length}`);

const id4 = ticketIdOf("discord", "msg120", 0);
const s4 = await root.submit({ type: "input", content: "ASK_TICKET msg120", requestId: "q4-tool" }, ctx);
const t0 = Date.now();
const r4 = await s4.wait(ctx);
const runMs = Date.now() - t0;
let ticketState = "missing";
for (const id of await ticketIds()) if ((await docOf(id))?.ticketId === id4) ticketState = JSON.stringify(((await h.getTask(id, ctx)) as any).state.status);
console.log(`Q4 main run ended: run=${r4.status} after ${runMs}ms; ticket ${id4} status=${ticketState} while run already ended`);

await h.close(ctx);
