import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { startAssignment, startRetry } from "./assignment.ts";
import { CTX } from "./ctx.ts";
import { driveDeliveries } from "./deliver.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TicketStateDoc } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";
import { CoreError } from "./errors.ts";
import { faultText, titleOf } from "./messages.ts";
import { deliverReceipt } from "./outbox.ts";
import type { Runtime } from "./runtime-context.ts";
import { carryOutStop } from "./stop.ts";
import { checkpointOf, inputOf, isEnded, isFaulted, scanTickets } from "./ticket-lookup.ts";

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
