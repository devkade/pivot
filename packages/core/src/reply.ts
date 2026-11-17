import type { ReplyInput, ReplyResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, threadChannelOf } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { replyMessageId, threadDocKeyOf } from "./ids.ts";
import { deliverReceipt } from "./outbox.ts";
import type { Runtime } from "./runtime-context.ts";

export async function reply(rt: Runtime, input: ReplyInput): Promise<ReplyResult> {
  if (
    typeof input?.threadKey !== "string" ||
    input.threadKey === "" ||
    typeof input.text !== "string" ||
    input.text === "" ||
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey === ""
  ) {
    throw new CoreError("invalid_input", "reply: threadKey, text and idempotencyKey must be non-empty strings");
  }
  const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(input.threadKey), CTX);
  if (!thread) throw new CoreError("unknown_thread", `reply: the thread ${input.threadKey} is unknown`);

  // No Receipt may exist for a thread whose answerer has no channel: nothing would ever send it.
  if (!rt.channel(threadChannelOf(thread))) {
    throw new CoreError("no_messenger", `reply: the thread ${input.threadKey} has no messenger; answer in plain text in this conversation instead`);
  }

  const messageId = replyMessageId(input.idempotencyKey);
  await rt.harness.commit(async (tx) => {
    const doc = await tx.doc(ReceiptDoc, messageId, null);
    if (doc.threadKey !== "") return;
    const now = rt.now();
    doc.threadKey = input.threadKey;
    doc.text = input.text;
    doc.status = "pending";
    doc.attempts = 0;
    doc.updatedAt = now;
    doc.createdAt = now;
    (await tx.doc(OutboxDoc)).pending.push(messageId);
  }, CTX);
  await rt.failpoint("reply.after-receipt-commit");
  return { receipt: await deliverReceipt(rt, messageId) };
}
