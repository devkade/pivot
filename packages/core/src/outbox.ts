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
