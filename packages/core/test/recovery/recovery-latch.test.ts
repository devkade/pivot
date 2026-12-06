import assert from "node:assert/strict";
import { test } from "node:test";
import type { Cursor, Storage, StorageWrite, TaskId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createFakeMessenger } from "@pivot/extension-api/testing";
import { ctx, observedTelemetry, scripted, say, SOURCE, startPivot } from "../kit.ts";
import { migrateLatchWaits } from "../../src/migrate-latch.ts";
import { profileExecutor, shield, TEST_OPTIONS, ticketTerminal } from "../recovery-kit.ts";

// An upgrade from a build whose decided period waited on a `pivot.latch` child to one that sleeps on the settle signal.
// The record shape below is the old build's own: a `pivot.ticket` parked in `waiting` on a live latch. Nothing in the
// current code can commit it, so a test writes it straight to storage, as the old build did.
type TaskShape = {
  readonly id: number;
  readonly input: { readonly lane: number | null };
  readonly conversationId: number;
  readonly background: boolean;
  readonly memos?: Readonly<Record<string, unknown>>;
  readonly restarts?: number;
  readonly state: {
    readonly status: string;
    readonly outcome?: { readonly status: string };
    readonly checkpoint?: { readonly phase?: string; readonly lane?: number | null; readonly latch?: number };
    readonly signals?: readonly { readonly signal: string }[];
    readonly on?: readonly number[];
    readonly until?: number;
  };
};

async function records(storage: Storage, kind: string): Promise<readonly TaskShape[]> {
  const found: TaskShape[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await storage.scanTasks({ kind }, 50, cursor, ctx);
    found.push(...(page.items as unknown as readonly TaskShape[]));
    cursor = page.next;
  } while (cursor !== undefined);
  return found;
}

// Rewrites the settled period into the old build's wait: a latch child, and the Ticket parked on it. `settled` ends the
// child first, the way a Report that committed before the crash did.
async function asLegacyWait(storage: Storage, options: { readonly settled?: boolean } = {}): Promise<void> {
  const [ticket] = await records(storage, "pivot.ticket");
  assert.equal(ticket?.state.checkpoint?.phase, "settle", "the open period is the decided one");
  const stored = (await storage.task(ticket.id as TaskId, ctx)) as unknown as TaskShape;
  const latch = (await storage.mintId<TaskId>()) as unknown as number;
  // The old build created the child from a Ticket task, so Durable copied `background` and the conversation; the latch
  // itself was never a background boundary. Its own record: `input` null, the Ticket as owner.
  const child: TaskShape = {
    ...stored,
    id: latch,
    kind: "pivot.latch",
    version: 1,
    input: null,
    owner: ticket.id,
    background: false,
    state: { status: "sleeping", until: Date.now() + 7 * 24 * 3600_000, checkpoint: { phase: "wait" } },
    memos: { seeded: { version: 1, value: ticket.id } },
    restarts: 1,
  } as never;
  const ended: TaskShape = { ...child, state: { status: "terminal", outcome: { status: "aborted" } }, memos: undefined, restarts: undefined };
  const writes: StorageWrite[] = [
    { type: "task", value: (options.settled === true ? ended : child) as never },
    {
      type: "task",
      value: {
        ...stored,
        state: {
          status: "waiting",
          on: [latch],
          policy: "allSettled",
          checkpoint: { phase: "settle", lane: ticket.state.checkpoint?.lane ?? null, latch },
        },
      } as never,
    },
  ];
  const result = await storage.commit([writes], () => {}, ctx);
  assert.equal(result.kind, "stored", "the legacy records were stored");
}

// Counts task writes per kind, so a second open can be shown to migrate nothing.
function counting(base: Storage): { readonly storage: Storage; readonly writes: Map<string, number> } {
  const writes = new Map<string, number>();
  const storage = new Proxy(shield(base), {
    get(target, property) {
      if (property === "commit") {
        return (batches: readonly (readonly StorageWrite[])[], receive: never, context: never) => {
          for (const write of batches.flat()) {
            if (write.type !== "task") continue;
            const kind = write.value.kind;
            writes.set(kind, (writes.get(kind) ?? 0) + 1);
          }
          return target.commit(batches as never, receive, context);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return { storage, writes };
}

test("an upgraded store: a period parked on a live latch is moved onto the settle signal and completes (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension, whenStarted } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const trigger = await messenger.emit({ text: "please write hello.txt" });
  const ticket = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
  await whenStarted(1);
  await first.stop();
  await asLegacyWait(base);
  const [legacy] = await records(base, "pivot.ticket");
  assert.equal(legacy?.state.status, "waiting", "the old build's period waits on its latch");

  const counted = counting(base);
  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: counted.storage });
  try {
    // The migration runs before `Harness.open`: the latch is terminal (nothing can ever end a record whose definition is
    // gone) and the period sleeps on the signal instead of joining a task that will not end.
    const [latch] = await records(base, "pivot.latch");
    assert.deepEqual([latch?.state.status, latch?.state.outcome?.status], ["terminal", "aborted"], "the legacy latch ended aborted");
    assert.deepEqual([latch?.memos, latch?.restarts], [undefined, undefined], "and carries no memo or restart count, as Durable's own terminal transition drops them");
    assert.equal(counted.writes.get("pivot.latch"), 1, "the migration wrote it");
    const [moved] = await records(base, "pivot.ticket");
    assert.deepEqual([moved?.state.status, moved?.state.signals?.map((one) => one.signal)], ["sleeping", ["pivot.ticket-settled"]], "the period waits on the settle signal");
    assert.equal(moved?.state.until, undefined, "with no deadline, as the latch had none");
  } finally {
    await second.stop();
  }

  // A second open finds nothing to move, and leaving the period asleep proves the wait has no clock of its own.
  const clean = counting(base);
  const third = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: clean.storage });
  try {
    assert.deepEqual([clean.writes.get("pivot.latch") ?? 0, clean.writes.get("pivot.ticket") ?? 0], [0, 0], "a second open moves no task");
    assert.equal((await records(base, "pivot.ticket"))[0]?.state.status, "sleeping", "the period is still asleep");
  } finally {
    await third.stop();
  }

  const telemetry = observedTelemetry();
  const fourth = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  try {
    await fourth.core.report({ ticketId: ticket.ticketId, state: "ready", text: "done", evidence: "wrote it" });
    await telemetry.waitFor(() => ticketTerminal(base), "the upgraded Ticket to complete");
    const view = await fourth.core.read({ kind: "ticket", ticketId: ticket.ticketId });
    assert.deepEqual([view?.stage, view?.outcome?.text], ["completed", "done"]);
  } finally {
    await fourth.stop();
  }
});

// A Report that committed before the crash already recorded its result: the old build's join ends the period by itself
// once the latch is terminal, so the migration must leave that period `waiting` rather than strand it on a new key. The
// migration is called directly, so its own decision is observed before Recovery's signal could cover for it.
test("an upgraded store: a period whose result is recorded wakes through its old join and completes (re0 step 4)", TEST_OPTIONS, async () => {
  const main = scripted(() => say("ok"));
  const exec = scripted(() => say("unused"));
  const { extension, whenStarted } = profileExecutor({ submit: false });
  const messenger = createFakeMessenger();
  const base = new MemoryStorage();

  const first = await startPivot({ main, exec, executor: extension, messenger, storage: shield(base) });
  const trigger = await messenger.emit({ text: "please write hello.txt" });
  const ticket = await first.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: "write hello.txt" });
  await whenStarted(1);
  await first.stop();

  // The result is written straight into the period's document, with no signal: the old build recorded it in the commit
  // and the crash took the abort that followed, so only the join on a terminal latch can finish this period.
  const [period] = await records(base, "pivot.ticket");
  assert.ok(period, "the period exists");
  const stateDoc = (await base.scanDocuments({ scope: { kind: "task", taskId: period.id as never }, at: "current", kind: "pivot.ticket-state" }, 1, undefined, ctx)).items[0];
  assert.ok(stateDoc, "the period's state document exists");
  const storedDoc = await base.document(stateDoc.id, "current", ctx);
  assert.ok(storedDoc, "and has content");
  await base.commit([[{ type: "document.change", id: stateDoc.id, content: { kind: "base", version: storedDoc.version, value: { ...storedDoc.value, result: { state: "ready", text: "done", evidence: "wrote it" } } } }]], () => {}, ctx);
  await asLegacyWait(base);

  await migrateLatchWaits(base);

  const [latch] = await records(base, "pivot.latch");
  assert.equal(latch?.state.status, "terminal", "the migration ended the old child");
  const [parked] = await records(base, "pivot.ticket");
  assert.deepEqual([parked?.state.status, parked?.state.signals, parked?.memos], ["waiting", undefined, undefined], "and left the period on its join, with no signal to send");

  const telemetry = observedTelemetry();
  const second = await startPivot({ main, exec, executor: extension, messenger: messenger.restart(), storage: shield(base), telemetry });
  try {
    await telemetry.waitFor(() => ticketTerminal(base), "the upgraded Ticket to complete");
    const view = await second.core.read({ kind: "ticket", ticketId: ticket.ticketId });
    assert.deepEqual([view?.stage, view?.outcome?.text], ["completed", "done"], "the recorded result sealed the period");
  } finally {
    await second.stop();
  }
});
