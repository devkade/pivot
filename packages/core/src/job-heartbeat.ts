// A Ticket waiting on its own background job is alive, not stalled: the core says so in the Ticket's start thread on the
// heartbeat cadence (progress.ts), naming the job and how long it has run. It is posted straight through the outbox, so
// it costs no model turn, Main's or the Executor's.
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, threadChannelOf, type JobRecordValue } from "./docs.ts";
import { replyMessageId, threadDocKeyOf } from "./ids.ts";
import { deliverReceipt } from "./outbox.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf, isEnded } from "./ticket-lookup.ts";

/** The heartbeat cadence of a Ticket's job: the throttle a heartbeat `progress` call has (progress.ts). */
export const JOB_HEARTBEAT_MS = 15 * 60_000;

// The beat each job last posted in this process, so the watch loop's tick commits nothing between beats. A restart
// forgets it; the Receipt's key then makes a repeat of the same beat a no-op.
const posted = new Map<string, number>();

const oneLine = (command: string): string => {
  const line = command.replace(/\s+/g, " ").trim();
  return line.length > 80 ? `${line.slice(0, 77)}...` : line;
};

/** Posts beat `beat` (1 for the first JOB_HEARTBEAT_MS) of a running Ticket job once. A no-op without a channel to post in. */
export async function postJobHeartbeat(rt: Runtime, ticketId: string, job: JobRecordValue, beat: number): Promise<void> {
  const seen = `${ticketId}:${job.id}:${job.startedAtMs}`;
  if ((posted.get(seen) ?? 0) >= beat) return;
  posted.set(seen, beat);
  const minutes = Math.round((beat * JOB_HEARTBEAT_MS) / 60_000);
  const text = `Waiting on job ${job.id}, running for ${minutes} min: ${oneLine(job.command)}`;
  const key = `job-heartbeat:${ticketId}:${job.id}:${beat}`;
  const messageId = replyMessageId(key);
  const pending = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return false;
    const threadKey = inputOf(record).startThread;
    const thread = await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null);
    if (!rt.channel(threadChannelOf(thread))) return false;
    const receipt = await tx.doc(ReceiptDoc, messageId, null);
    if (receipt.threadKey !== "") return false;
    const now = rt.now();
    Object.assign(receipt, { threadKey, text, key, createdAt: now, updatedAt: now });
    (await tx.doc(OutboxDoc)).pending.push(messageId);
    return true;
  }, CTX);
  if (pending) void deliverReceipt(rt, messageId).catch(rt.reportExtension);
}
