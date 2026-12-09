import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { startAssignment } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { driveDeliveries } from "./deliver.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TicketRecordDoc, TicketStateDoc, threadChannelOf } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";
import { CoreError } from "./errors.ts";
import { resumeHeld } from "./hold.ts";
import { faultText, titleOf } from "./messages.ts";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import { deliverReceipt, endFailedReceipt, isOpeningReceipt, sweepOpenings, type OpeningCounts } from "./outbox.ts";
import type { Runtime } from "./runtime-context.ts";
import { carryOutStop } from "./stop.ts";
import { allTicketsIn, checkpointOf, inputOf, isEnded, isFaulted, type TicketRecord } from "./ticket-lookup.ts";

const OUTBOX_SWEEP_MS = 30_000;
const OUTBOX_MAX_ATTEMPTS = 8;
const OUTBOX_BACKOFF_BASE_MS = 5_000;
const OUTBOX_BACKOFF_MAX_MS = 300_000;

const backoffMs = (attempts: number): number => Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** attempts);

// Open Tickets are re-driven from where they were cut off. Everything here is idempotent, so a crash inside the pass is
// just another crash.
//
// What Durable's own resume does not do, and why this pass stays: `harness.resume()` makes a phase cut off mid-run
// runnable again, and the start phase carries on by itself. But a period whose start phase already committed `sleeping`
// has nothing left to resume — it waits for its settle signal, and the crash it is recovering from happened after the
// Assignment was handed to the Executor. Only this pass knows to wake it (a Report's result committed without its signal)
// or to carry out a stop decided before the crash. Removing the start branch below leaves the attention Tickets stuck: eight
// tests in `recovery/` fail, because nothing else delivers the settle signal or re-drives the delivery.
export function recoverAssignments(rt: Runtime, records: readonly TicketRecord[]): Promise<void> {
  return rt.telemetry.startSpan({ name: "pivot.recovery" }, async (span) => {
    let assignments = 0;
    let settles = 0;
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
      if (checkpoint?.phase !== "settle" || !state) continue;
      if (state.result !== null) {
        // A Report recorded the result and the process died before its signal. Delivering it again is the same key, so the
        // period wakes exactly as the Report would have woken it; nothing replays the extension's Report.
        await rt.harness.signal(record.id as TaskId, TicketSettled, settleKeyOf(record.id), {}, CTX);
        settles += 1;
        continue;
      }
      const input = inputOf(record);
      if (!rt.executors.of(input)) {
        waiting += 1;
        continue;
      }
      await rt.lock(input.ticketId, async () => {
        await rt.failpoint("recovery.before-start");
        const lane = (checkpoint.lane ?? undefined) as ConversationId | undefined;
        await startAssignment(rt, input, lane, () => {});
        rt.started.add(record.id);
        try {
          await driveDeliveries(rt, input.ticketId);
        } catch (error) {
          if (!(error instanceof CoreError)) throw error;
        }
      });
      assignments += 1;
    }
    span.setAttributes({ assignments, settles, faulted, stopped, waiting });
  });
}

// One note per faulted period, for ever: the request id dedupes it. A period a Resume has replaced is not noted: the
// Ticket is open again. One commit each, because a second admission in a commit would follow the first one's table write.
// A held Resume whose approved card covers it starts here when nothing else did: approval consumes as part of its own
// transaction, so this catches a message that arrived held after the last approval, and whatever an older build left.
export async function reconcileHeld(rt: Runtime, records: readonly TicketRecord[]): Promise<void> {
  const held = await rt.harness.commit(async (tx) => {
    const found: string[] = [];
    for (const record of records) {
      const ticketId = inputOf(record).ticketId;
      const doc = await tx.doc(TicketRecordDoc, ticketId, null);
      if ((doc.heldDeliveries ?? []).length > 0) found.push(ticketId);
    }
    return found;
  }, CTX);
  for (const ticketId of held) await resumeHeld(rt, ticketId);
}

export async function noticeFaulted(rt: Runtime): Promise<void> {
  const snapshots = await rt.harness.commit((tx) => allTicketsIn(tx), CTX);
  const newest = new Map<string, number>();
  for (const { record } of snapshots) newest.set(inputOf(record).ticketId, record.id);
  for (const { record } of snapshots) {
    if (!isFaulted(record)) continue;
    const input = inputOf(record);
    if (newest.get(input.ticketId) !== record.id) continue;
    const requestId = `fault:${input.ticketId}:${record.id}`;
    rt.emit({ kind: "ticket-finished", ticketId: input.ticketId, outcome: "failed" });
    await rt.harness.commit(async (tx) => {
      if (await tx.submissionByRequest(rt.root.id, requestId)) return;
      await rt.root.admit(tx, {
        type: "input",
        content: faultText(displayIdOf(input.ticketId, slugOfTicket(input)), input.startThread, titleOf(input.brief), rt.channel(input.source.entry) !== undefined),
        requestId,
        whenBusy: "followUp",
        onAbort: "keep",
        entry: { kind: "pivot.fault", data: { ticketId: input.ticketId, startThread: input.startThread } },
      });
    }, CTX);
  }
}

type SweepCounts = {
  readonly sent: number;
  readonly gone: number;
  readonly failed: number;
  // The opening lines of new Tickets: sent once their Thread stayed silent past OPEN_NOTICE_DELAY_MS, dropped when it
  // heard from someone, still waiting inside that window (outbox.ts `sweepOpenings`).
  readonly opening: OpeningCounts;
};

// `afterOpen`: the first pass of a process ignores backoff, because any attempt in flight died with the old process.
export async function sweepOutbox(rt: Runtime, options: { readonly afterOpen?: boolean } = {}): Promise<SweepCounts> {
  const index = await rt.harness.snapshot(OutboxDoc, CTX);
  let sent = 0;
  let gone = 0;
  let failed = 0;
  // On startup a visible but unconfirmed reply must be reconciled before an opening on the same Thread can retry.
  const pending = [...(index?.pending ?? [])].sort((a, b) => Number(isOpeningReceipt(a)) - Number(isOpeningReceipt(b)));
  const deferredThreads = new Set<string>();
  for (const messageId of pending) {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (receipt?.status !== "pending") {
      await rt.harness.commit(async (tx) => {
        const outbox = await tx.doc(OutboxDoc);
        const position = outbox.pending.indexOf(messageId);
        if (position >= 0) outbox.pending.splice(position, 1);
      }, CTX);
      continue;
    }
    const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
    if (!thread || !rt.channel(threadChannelOf(thread))) continue;
    const opening = isOpeningReceipt(messageId);
    if (opening && deferredThreads.has(receipt.threadKey)) continue;
    const exhausted = receipt.attempts >= OUTBOX_MAX_ATTEMPTS;
    if (!exhausted && !options.afterOpen && receipt.attempts > 0 && rt.now() < receipt.lastAttemptAt + backoffMs(receipt.attempts)) {
      if (!opening && receipt.lastError !== undefined) deferredThreads.add(receipt.threadKey);
      continue;
    }
    const delivered = await (exhausted ? endFailedReceipt(rt, messageId) : deliverReceipt(rt, messageId));
    if (delivered?.status === "sent") sent += 1;
    else if (delivered?.status === "gone") gone += 1;
    else if (delivered?.status === "failed") failed += 1;
    else if (!opening && delivered && delivered.attempts > 0) deferredThreads.add(receipt.threadKey);
  }
  // A Main reply may already be visible after an interrupted send. Reconcile it before checking a new opening for silence.
  const opening = await sweepOpenings(rt, deferredThreads);
  return { sent, gone, failed, opening };
}

async function outboxIsEmpty(rt: Runtime): Promise<boolean> {
  const index = await rt.harness.snapshot(OutboxDoc, CTX);
  return (index?.pending.length ?? 0) === 0 && (index?.opening?.length ?? 0) === 0;
}

export function startOutboxSweeper(rt: Runtime): { stop(): Promise<void> } {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const pass = (afterOpen: boolean): void => {
    running = running.then(async () => {
      if (stopped) return;
      try {
        // A pass with nothing queued does nothing, so it records nothing (neither this span nor the opening sweep's): on
        // a quiet instance these passes were two thirds of every span stored. The first pass of a process is always
        // recorded, so each open shows its sweep. A read that fails counts as not empty, so the span records the failure.
        if (!afterOpen && (await outboxIsEmpty(rt).catch(() => false))) return;
        await rt.telemetry.startSpan({ name: "pivot.recovery.outbox", attributes: { afterOpen } }, async (span) => {
          const counts = await sweepOutbox(rt, { afterOpen });
          span.setAttributes({
            sent: counts.sent,
            gone: counts.gone,
            failed: counts.failed,
            openingSent: counts.opening.sent,
            openingDropped: counts.opening.dropped,
            openingWaiting: counts.opening.waiting,
          });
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
