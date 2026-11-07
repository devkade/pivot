import type { ConversationId, TaskId, Tx } from "@earendil-works/pi-durable";
import type { SourceInstance } from "@pivot/plugin-sdk";
import { startAssignment, startRetry } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { deliver, driveDeliveries } from "./deliver.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc, type TicketThreadsState } from "./docs.ts";
import { threadDocKeyOf, triggerRefOf } from "./ids.ts";
import { CoreError } from "./errors.ts";
import { releaseRecord, type ReleasedCard } from "./handback.ts";
import { faultText, titleOf } from "./messages.ts";
import { deliverReceipt } from "./outbox.ts";
import { executorsCard, relayText } from "./receive.ts";
import type { Runtime } from "./runtime-context.ts";
import { carryOutStop } from "./stop.ts";
import { checkpointOf, inputOf, isEnded, isFaulted, scanTickets, type TicketRecord } from "./ticket-lookup.ts";

export const OUTBOX_SWEEP_MS = 30_000;
export const OUTBOX_MAX_ATTEMPTS = 8;
export const OUTBOX_BACKOFF_BASE_MS = 5_000;
export const OUTBOX_BACKOFF_MAX_MS = 300_000;

const backoffMs = (attempts: number): number => Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** attempts);

// Open Tickets are re-driven from where they were cut off. Everything here is idempotent, so a crash inside the pass is
// just another crash.
export function recoverAssignments(rt: Runtime): Promise<void> {
  return rt.telemetry.startSpan({ name: "pivot.recovery" }, async (span) => {
    const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
    let assignments = 0;
    let latches = 0;
    let faulted = 0;
    let stopped = 0;
    let waiting = 0;
    for (const record of records) {
      if (isFaulted(record)) faulted += 1;
      if (isEnded(record)) continue;
      const checkpoint = checkpointOf(record);
      const state = await rt.harness.snapshot(TicketStateDoc, record.id as TaskId, CTX);
      if (state?.stopping === true) {
        const input = inputOf(record);
        await rt.lock(input.ticketId, () => carryOutStop(rt, { ticketId: input.ticketId, taskId: record.id as number, input }));
        stopped += 1;
        continue;
      }
      if (checkpoint?.phase !== "settle") continue;
      if (!state) continue;
      if (state.result !== null) {
        await rt.harness.abortTask(checkpoint.latch as TaskId, CTX);
        latches += 1;
        continue;
      }
      const input = inputOf(record);
      if (!rt.executors.of(input)) {
        waiting += 1;
        continue;
      }
      // `resumeSuppressed` reads off `state`, already fetched above: a second read right before `startAssignment`
      // delays the plugin's own `start` call by a tick, which a period's first start cannot tolerate (see assignment.ts).
      const suppressResume = state.resumeSuppressed === true;
      await rt.lock(input.ticketId, async () => {
        const lane = (checkpoint.lane ?? undefined) as ConversationId | undefined;
        await startAssignment(rt, input, lane, () => {}, suppressResume);
        const current = await rt.harness.snapshot(TicketStateDoc, record.id as TaskId, CTX);
        for (const entry of current?.retries ?? []) await startRetry(rt, input, entry, lane, () => {});
        rt.started.add(record.id);
        try {
          await driveDeliveries(rt, input.ticketId);
        } catch (error) {
          if (!(error instanceof CoreError)) throw error;
        }
      });
      assignments += 1;
    }
    span.setAttributes({ assignments, latches, faulted, stopped, waiting });
  });
}

type ReleasedFault = { readonly source: SourceInstance; readonly triggerId: string };

// The read-then-maybe-release step every walk of a Ticket's `TicketThreadsDoc.pending` shares: a key whose Trigger no
// longer names this Ticket, or whose delivery already carries a `handback`, is stale and is dropped with no relay.
// Everything else goes back to Main through `releaseRecord`, whether or not it has a `delivered` entry of its own: F3b's
// faulted-period sweep below always finds one (the Trigger reached the ledger before the fault); F4b's crashed-hand-over
// reconciliation often does not (the crash fell before `deliver` ever wrote it), and `releaseRecord` accepts `undefined`
// for exactly that case.
async function releasePendingKey(tx: Tx, rt: Runtime, ticketId: string, index: TicketThreadsState, key: string, reason: string): Promise<ReleasedCard | undefined> {
  const trigger = await tx.doc(TriggerDoc, key, null);
  trigger.delivered ??= [];
  const recorded = trigger.delivered.find((item) => item.ticketId === ticketId);
  const stillOwned = trigger.received && trigger.disposition !== null && trigger.disposition.kind === "ticket" && trigger.disposition.ticketId === ticketId;
  if (!stillOwned || (recorded !== undefined && recorded.handback !== undefined)) {
    const stale = index.pending.indexOf(key);
    if (stale >= 0) index.pending.splice(stale, 1);
    return undefined;
  }
  return releaseRecord(tx, rt, trigger, ticketId, key, recorded, reason, undefined, undefined);
}

// F3b: a faulted period seals with no Report, and that seal retires its own `TicketStateDoc.deliveries`, the ledger
// `stop`'s own release (handback.ts's releaseRecord, via stop.ts's releaseStranded) reads; nothing is left to find a
// fan-out Trigger stuck on the dead Ticket. `receive.ts`'s fan-out commit and `deliver.ts` both mirror every such
// hand-over into `TicketThreadsDoc.pending` (session scope, so it survives the seal); this is the only place that index
// is ever read back for a faulted period. Idempotent and safe to call on every boot: a key already released (or never
// fan-out's to begin with) is pruned here without a second relay, same guards `releasePendingKey` itself already
// carries (disposition kind, no prior handback). Gated the same way `handback` and `stop`'s release are (ADR 0002):
// off, this runs nothing and writes nothing.
async function releaseFaultedTriggers(rt: Runtime, ticketId: string): Promise<void> {
  const released = await rt.harness.commit(async (tx): Promise<ReleasedFault[]> => {
    const index = await tx.doc(TicketThreadsDoc, ticketId, null);
    const keys = [...index.pending];
    if (keys.length === 0) return [];
    const result: ReleasedFault[] = [];
    const cards: ReleasedCard[] = [];
    const releasedKeys: string[] = [];
    // Read phase: every Trigger this index still names, each with its own `candidatesIn` scan inside `releaseRecord`,
    // before the one admission below (pi-durable allows exactly one per commit; see stop.ts's releaseStranded).
    for (const key of keys) {
      const out = await releasePendingKey(tx, rt, ticketId, index, key, `ticket ${ticketId} ended without a report`);
      if (!out) continue;
      cards.push(out);
      releasedKeys.push(key);
      result.push({ source: { plugin: out.trigger.source.plugin, instance: out.trigger.source.instance }, triggerId: out.trigger.triggerId });
    }
    // Write phase: the one admission this commit may make, carrying every released Trigger's relay.
    if (cards.length > 0) {
      const first = cards[0]!;
      await rt.root.submit(tx, {
        type: "input",
        content: cards.map((card) => relayText(card.trigger, card.candidates, card.canAttach, card.hasMessenger, executorsCard(rt))).join("\n\n---\n\n"),
        requestId: `fault-release:${ticketId}:${releasedKeys.join(",")}`,
        whenBusy: "followUp",
        entry: {
          kind: "pivot.trigger",
          data: { triggerRef: triggerRefOf(first.trigger.source, first.trigger.triggerId), threadKey: first.trigger.threadKeys[0]!, text: first.trigger.text },
        },
      });
    }
    return result;
  }, CTX);
  for (const item of released) {
    rt.emit({ kind: "disposition", source: item.source, triggerId: item.triggerId, outcome: "handback", ticketIds: [ticketId] });
  }
  if (released.length > 0) await rt.failpoint("recovery.after-release");
}

// F4b: the hand-over `receive.ts` runs after its own commit (which, since that row, writes the same Disposition and
// `TicketThreadsDoc.pending` key together) can itself be interrupted by a crash, between that commit and `deliver` ever
// running. The messenger cursor has already moved (receive.ts's `upsertCursor`), so catch-up never resends the Trigger,
// and the Ticket's own ledger never received it either, so nothing the open period does on its own will drive it. This
// walks every Ticket's `pending` index at boot, before any plugin can hand it a live Trigger, and finishes what the
// crash interrupted: delivered through the ordinary `deliver` path if the Ticket is still open (the crash left nothing
// for `deliver` to find "already recorded", so it runs in full, exactly like the replayed `receive` F1-crash already
// covers), released to Main like any other stranded Trigger if the Ticket had already ended by the time this runs.
// Calling `deliver` on an ended-but-not-stopped Ticket would itself start a fresh Resume instead (F3d's known gap, not
// this row's: deliver.ts's resumed branch does not mirror into `pending`), which is not what a crashed hand-over to an
// open Ticket should produce, so this only ever calls `deliver` while the Ticket is still open and releases directly
// otherwise. Idempotent: a key already delivered, already released, or no longer this Ticket's has nothing left for
// this to do, so a second boot before the first finished is just another crash. `deliver` itself can fail after its
// own commit already landed (F4c: its Executor hand-off, not the commit, refused), so a CoreError here is only ever
// read as "release to Main" once a fresh read confirms no `delivered` entry exists; see the catch block below. Gated
// the same way the rest of fan-out is (ADR 0002): off, this reads and writes nothing.
export async function completeFanoutHandovers(rt: Runtime): Promise<void> {
  if (rt.options.routing?.fanout !== true) return;
  const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
  const newest = new Map<string, TicketRecord>();
  for (const record of records) newest.set(inputOf(record).ticketId, record);
  for (const [ticketId, record] of newest) {
    const index = await rt.harness.snapshot(TicketThreadsDoc, ticketId, CTX);
    for (const key of [...(index?.pending ?? [])]) {
      const trigger = await rt.harness.snapshot(TriggerDoc, key, CTX);
      if (!trigger) continue;
      const stillOwned = trigger.received && trigger.disposition !== null && trigger.disposition.kind === "ticket" && trigger.disposition.ticketId === ticketId;
      if (!stillOwned) continue;
      if ((trigger.delivered ?? []).some((entry) => entry.ticketId === ticketId)) continue;
      if (isEnded(record)) {
        await releaseStuckHandover(rt, ticketId, key, `ticket ${ticketId} ended before the hand-over completed`);
        continue;
      }
      try {
        await deliver(rt, { ticketId, source: trigger.source, triggerId: trigger.triggerId });
      } catch (error) {
        if (!(error instanceof CoreError)) throw error;
        // `deliver` commits the ledger entry (TriggerDoc.delivered, TicketStateDoc.deliveries) before it ever calls
        // driveDeliveries, so a CoreError here can land on either side of that commit: a real refusal before it (the
        // Ticket wasn't fan-out's to take after all), or an Executor failure after it (the hand-over is already in
        // the Ticket's ledger; only handing it to an Executor failed). Re-reading `delivered` tells the two apart: a
        // recorded entry means the commit landed, so this leaves it where it is for the open period's own replay
        // (driveDeliveries, run again by `recoverAssignments` on the next boot) instead of also handing it to Main.
        const after = await rt.harness.snapshot(TriggerDoc, key, CTX);
        if ((after?.delivered ?? []).some((entry) => entry.ticketId === ticketId)) continue;
        // The Ticket fan-out picked would not take the hand-over after all (e.g. it stopped in the same window the
        // crash fell in): a person's message must not disappear, so it goes back to Main, exactly as receive.ts's own
        // fallbackToMain does when `deliver` refuses a hand-over it calls directly.
        await releaseStuckHandover(rt, ticketId, key, `ticket ${ticketId} refused the hand-over`);
      }
    }
  }
}

async function releaseStuckHandover(rt: Runtime, ticketId: string, key: string, reason: string): Promise<void> {
  const card = await rt.harness.commit(async (tx): Promise<ReleasedCard | undefined> => {
    const index = await tx.doc(TicketThreadsDoc, ticketId, null);
    const out = await releasePendingKey(tx, rt, ticketId, index, key, reason);
    if (!out) return undefined;
    await rt.root.submit(tx, {
      type: "input",
      content: relayText(out.trigger, out.candidates, out.canAttach, out.hasMessenger, executorsCard(rt)),
      requestId: `fanout-stuck:${ticketId}:${key}`,
      whenBusy: "followUp",
      entry: {
        kind: "pivot.trigger",
        data: { triggerRef: triggerRefOf(out.trigger.source, out.trigger.triggerId), threadKey: out.trigger.threadKeys[0]!, text: out.trigger.text },
      },
    });
    return out;
  }, CTX);
  if (card) rt.emit({ kind: "disposition", source: card.trigger.source, triggerId: card.trigger.triggerId, outcome: "handback", ticketIds: [ticketId] });
}

// One note per faulted period, for ever: the request id dedupes it. A period a Resume has replaced is not noted: the
// Ticket is open again. One commit each, because a second admission in a commit would follow the first one's table write.
export async function noticeFaulted(rt: Runtime): Promise<void> {
  const records = await rt.harness.commit((tx) => scanTickets(tx), CTX);
  const newest = new Map<string, number>();
  for (const record of records) newest.set(inputOf(record).ticketId, record.id);
  for (const record of records) {
    if (!isFaulted(record)) continue;
    const input = inputOf(record);
    if (newest.get(input.ticketId) !== record.id) continue;
    if (rt.options.routing?.fanout === true) await releaseFaultedTriggers(rt, input.ticketId);
    const requestId = `fault:${input.ticketId}:${record.id}`;
    rt.emit({ kind: "ticket-finished", ticketId: input.ticketId, outcome: "failed" });
    await rt.harness.commit(async (tx) => {
      if (await tx.submissionByRequest(rt.root.id, requestId)) return;
      await rt.root.submit(tx, {
        type: "input",
        content: faultText(input.ticketId, input.startThread, titleOf(input.brief), rt.messenger(input.source.plugin) !== undefined),
        requestId,
        whenBusy: "followUp",
        entry: { kind: "pivot.fault", data: { ticketId: input.ticketId, startThread: input.startThread } },
      });
    }, CTX);
  }
}

export type SweepCounts = { readonly sent: number; readonly gone: number; readonly stuck: number };

// `afterOpen`: the first pass of a process ignores backoff, because any attempt in flight died with the old process.
export async function sweepOutbox(rt: Runtime, options: { readonly afterOpen?: boolean } = {}): Promise<SweepCounts> {
  const index = await rt.harness.snapshot(OutboxDoc, CTX);
  let sent = 0;
  let gone = 0;
  let stuck = 0;
  for (const messageId of [...(index?.pending ?? [])]) {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (!receipt || receipt.status !== "pending") {
      await rt.harness.commit(async (tx) => {
        const outbox = await tx.doc(OutboxDoc);
        const position = outbox.pending.indexOf(messageId);
        if (position >= 0) outbox.pending.splice(position, 1);
      }, CTX);
      continue;
    }
    const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
    if (!thread || !rt.messenger(thread.plugin)) continue;
    if (receipt.attempts >= OUTBOX_MAX_ATTEMPTS) {
      stuck += 1;
      continue;
    }
    if (!options.afterOpen && receipt.attempts > 0 && rt.now() < receipt.lastAttemptAt + backoffMs(receipt.attempts)) continue;
    const delivered = await deliverReceipt(rt, messageId);
    if (delivered.status === "sent") sent += 1;
    else if (delivered.status === "gone") gone += 1;
  }
  return { sent, gone, stuck };
}

export function startOutboxSweeper(rt: Runtime): { stop(): Promise<void> } {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const pass = (afterOpen: boolean): void => {
    running = running.then(async () => {
      if (stopped) return;
      try {
        await rt.telemetry.startSpan({ name: "pivot.recovery.outbox", attributes: { afterOpen } }, async (span) => {
          span.setAttributes({ ...(await sweepOutbox(rt, { afterOpen })) });
        });
      } catch {
        // the span records the failure; the next pass retries
      }
    });
  };
  pass(true);
  const every = rt.options.outboxSweepMs ?? OUTBOX_SWEEP_MS;
  const timer = every > 0 ? setInterval(() => pass(false), every) : undefined;
  timer?.unref();
  return {
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await running;
    },
  };
}
