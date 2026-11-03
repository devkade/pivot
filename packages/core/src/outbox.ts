import type { Receipt } from "./api.ts";
import { threadKey as makeThreadKey } from "@pivot/plugin-sdk";
import { CTX } from "./ctx.ts";
import { ReceiptDoc, type ReceiptState, ThreadDoc } from "./docs.ts";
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
  };
}

// Sends the text of a pending Receipt through its Channel once and records the answer. A failed send is not an
// error: the Receipt stays pending (reconciled in S2). A Receipt that already left pending is final.
export function deliverReceipt(rt: Runtime, messageId: string): Promise<Receipt> {
  return rt.telemetry.startSpan({ name: "pivot.outbox.send", attributes: { messageId } }, async (span) => {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (!receipt) throw new Error(`no Receipt ${messageId}`);
    if (receipt.status !== "pending") return toReceipt(messageId, receipt);

    const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
    const messenger = thread ? rt.messenger(thread.plugin) : undefined;
    let answer: "sent" | "gone" | "failed" = "failed";
    if (messenger) {
      try {
        answer = await messenger.send(makeThreadKey(receipt.threadKey), receipt.text, messageId);
      } catch (error) {
        span.setStatus({ status: "error", error: { name: "SendFailed", message: error instanceof Error ? error.message : String(error) } });
      }
    } else {
      span.setStatus({ status: "error", error: { name: "NoMessenger", message: "no messenger plugin for the thread" } });
    }
    span.setAttributes({ result: answer });

    return rt.harness.commit(async (tx) => {
      const doc = await tx.doc(ReceiptDoc, messageId, null);
      if (doc.status === "pending") {
        doc.attempts += 1;
        doc.updatedAt = rt.now();
        if (answer !== "failed") doc.status = answer;
      }
      return toReceipt(messageId, doc);
    }, CTX);
  });
}
