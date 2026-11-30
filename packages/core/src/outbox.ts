import type { Tx } from "@earendil-works/pi-durable";
import type { Receipt } from "./api.ts";
import { threadKey as makeThreadKey } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { OutboxDoc, OUTBOX_FAILED_KEPT, ReceiptDoc, type ReceiptState, ThreadDoc, threadChannelOf } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";

export function toReceipt(messageId: string, state: Readonly<ReceiptState>): Receipt {
  return {
    messageId,
    threadKey: makeThreadKey(state.threadKey),
    text: state.text,
    status: state.status,
    attempts: state.attempts,
    updatedAt: state.updatedAt,
    ...(state.lastError !== undefined ? { lastError: state.lastError } : {}),
  };
}

type Started = { readonly started: false; readonly receipt: Receipt } | { readonly started: true; readonly earlier: number | undefined };

// Sends the text of a pending Receipt through its Channel once and records the answer. A failed send is not an
// error: the Receipt stays pending and the sweeper retries it, and the Channel's own words are kept so the failure can be
// read later. A Receipt that already left pending is final.
// Every send is preceded by a commit that counts the attempt, so a Receipt with attempts > 0 may have reached the
// Channel and the messenger is told so, with the time of the first attempt: a later one that posted nothing must not
// make an old piece on the platform look recent.
// A message the Channel accepted is in the Thread: that is the fact `sweepOpenings` reads to decide a new Ticket's
// silence is over. `gone` counts: the platform found its own message already there.
async function markHeard(tx: Tx, threadKey: string, at: number): Promise<void> {
  const thread = await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null);
  if (thread.threadKey !== "") thread.lastMessageAt = at;
}

export function deliverReceipt(rt: Runtime, messageId: string): Promise<Receipt> {
  return rt.lock(`receipt:${messageId}`, () =>
    rt.telemetry.startSpan({ name: "pivot.outbox.send", attributes: { messageId } }, async (span) => {
      const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
      if (!receipt) throw new Error(`no Receipt ${messageId}`);
      if (receipt.status !== "pending") return toReceipt(messageId, receipt);

      const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
      const channel = thread ? rt.channel(threadChannelOf(thread)) : undefined;
      if (!channel) {
        span.setStatus({ status: "error", error: { name: "NoMessenger", message: "no messenger extension for the thread" } });
        return toReceipt(messageId, receipt);
      }

      const begun = await rt.harness.commit(async (tx): Promise<Started> => {
        const doc = await tx.doc(ReceiptDoc, messageId, null);
        if (doc.status !== "pending") return { started: false, receipt: toReceipt(messageId, doc) };
        const earlier = doc.attempts > 0 ? (doc.firstAttemptAt ?? doc.lastAttemptAt) : undefined;
        const now = rt.now();
        doc.attempts += 1;
        doc.firstAttemptAt = earlier ?? now;
        doc.lastAttemptAt = now;
        doc.updatedAt = now;
        return { started: true, earlier };
      }, CTX);
      if (!begun.started) return begun.receipt;
      await rt.failpoint("outbox.after-attempt-commit");

      let answer: "sent" | "gone" | "failed" = "failed";
      let failure: string | undefined;
      try {
        answer = await channel.send(
          makeThreadKey(receipt.threadKey),
          receipt.text,
          messageId,
          begun.earlier === undefined ? undefined : { earlierAttemptAt: begun.earlier },
        );
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        span.setStatus({ status: "error", error: { name: "SendFailed", message: failure } });
      }
      span.setAttributes({ result: answer });
      await rt.failpoint("outbox.after-send");

      const settled = await rt.harness.commit(async (tx) => {
        const doc = await tx.doc(ReceiptDoc, messageId, null);
        if (doc.status === "pending") {
          doc.updatedAt = rt.now();
          if (answer !== "failed") {
            doc.status = answer;
            delete doc.lastError;
            const outbox = await tx.doc(OutboxDoc);
            const index = outbox.pending.indexOf(messageId);
            if (index >= 0) outbox.pending.splice(index, 1);
            await markHeard(tx, doc.threadKey, rt.now());
          } else if (failure !== undefined) {
            // The person's next question and Main's next turn are minutes away; the words Discord refused have to
            // survive in the state, not only in a span.
            doc.lastError = failure;
          }
        }
        return toReceipt(messageId, doc);
      }, CTX);
      rt.emit({
        kind: "receipt",
        messageId,
        threadKey: settled.threadKey,
        result: answer,
        attempts: settled.attempts,
        ...(failure !== undefined ? { error: failure } : {}),
      });
      await rt.failpoint("outbox.after-status-commit");
      return settled;
    }),
  );
}

// Ends a Receipt that has used every attempt: `failed`, out of the outbox index, listed where the health board reads it.
// Returns the ended Receipt, or `undefined` when it already left pending (another turn or the sweeper got there first).
export function endFailedReceipt(rt: Runtime, messageId: string): Promise<Receipt | undefined> {
  return rt.lock(`receipt:${messageId}`, () =>
    rt.harness.commit(async (tx) => {
      const doc = await tx.doc(ReceiptDoc, messageId, null);
      if (doc.status !== "pending") return undefined;
      doc.status = "failed";
      doc.updatedAt = rt.now();
      const outbox = await tx.doc(OutboxDoc);
      const index = outbox.pending.indexOf(messageId);
      if (index >= 0) outbox.pending.splice(index, 1);
      const kept = (outbox.failed ?? []).filter((id) => id !== messageId);
      const newest = [...kept, messageId].slice(-OUTBOX_FAILED_KEPT);
      outbox.failed = newest;
      return toReceipt(messageId, doc);
    }, CTX),
  ).then((ended) => {
    if (ended === undefined) return undefined;
    rt.emit({
      kind: "receipt",
      messageId,
      threadKey: ended.threadKey,
      result: "failed",
      attempts: ended.attempts,
      ...(ended.lastError !== undefined ? { error: ended.lastError } : {}),
      final: true,
    });
    return ended;
  });
}

// How long a newly created Ticket's Thread may stay without a message before the core writes the one line that says the
// Ticket exists. Main's own reply normally lands seconds after `create_ticket`, and the Thread itself appeared under the
// person's message the moment it opened; this is the length of silence that still counts as "nothing went wrong". It is a
// wall-clock threshold a person thinks in, not a timeout inside a Ticket period. Tests set it through `openNoticeDelayMs`
// so a sweep can be driven without waiting.
export const OPEN_NOTICE_DELAY_MS = 60_000;

export type OpeningCounts = { readonly sent: number; readonly dropped: number; readonly waiting: number };

// Sends the opening line of a Ticket whose Thread is still silent `OPEN_NOTICE_DELAY_MS` after the Ticket opened, and
// forgets the ones that are no longer needed. A creation writes a held Receipt (`create-ticket.ts`) instead of posting
// anything; this runs inside the outbox sweep, so no Main run has to finish for it: a run that answered nothing leaves
// exactly this silence, which is what filling it is for.
// A line is dropped without sending when the Thread got a message meanwhile (`lastMessageAt`, which every accepted send
// stamps, Main's own `reply` included) or when the Receipt is no longer `pending` (the fallback already went out).
export function sweepOpenings(rt: Runtime): Promise<OpeningCounts> {
  return rt.lock("openings", () =>
    rt.telemetry.startSpan({ name: "pivot.outbox.opening" }, async (span) => {
      const index = await rt.harness.snapshot(OutboxDoc, CTX);
      const held = [...(index?.opening ?? [])];
      const counts = { sent: 0, dropped: 0, waiting: 0 };
      const delay = rt.options.openNoticeDelayMs ?? OPEN_NOTICE_DELAY_MS;
      for (const messageId of held) {
        const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
        if (receipt?.status !== "pending") {
          await releaseOpening(rt, messageId, undefined);
          counts.dropped += 1;
          continue;
        }
        const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
        if ((thread?.lastMessageAt ?? 0) >= receipt.createdAt) {
          await releaseOpening(rt, messageId, "gone");
          counts.dropped += 1;
          continue;
        }
        if (rt.now() - receipt.createdAt < delay) {
          counts.waiting += 1;
          continue;
        }
        await releaseOpening(rt, messageId, undefined, "queue");
        rt.emit({ kind: "ticket-unanswered", ticketId: openingTicketOf(messageId), threadKey: makeThreadKey(receipt.threadKey) });
        const delivered = await deliverReceipt(rt, messageId);
        if (delivered.status === "sent" || delivered.status === "gone") counts.sent += 1;
      }
      span.setAttributes(counts);
      return counts;
    }),
  );
}

// The messageId of an opening line is `open:<ticketId>` (ids.ts `openingMessageId`).
const OPENING_PREFIX = "open:";
const openingTicketOf = (messageId: string): string => messageId.slice(OPENING_PREFIX.length);

// Takes one opening line out of the held list. `status`: end it without sending (`gone`); `queue`: hand it to the outbox
// as an ordinary pending message; both absent: forget it, since its Receipt is no longer pending.
function releaseOpening(rt: Runtime, messageId: string, status: "gone" | undefined, queue?: "queue"): Promise<void> {
  return rt.harness.commit(async (tx) => {
    const outbox = await tx.doc(OutboxDoc);
    outbox.opening = (outbox.opening ?? []).filter((id) => id !== messageId);
    if (status !== undefined) {
      const doc = await tx.doc(ReceiptDoc, messageId, null);
      if (doc.status === "pending") {
        doc.status = status;
        doc.updatedAt = rt.now();
      }
    }
    if (queue !== undefined && !outbox.pending.includes(messageId)) outbox.pending.push(messageId);
  }, CTX);
}
