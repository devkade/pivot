import type { Tx } from "@earendil-works/pi-durable";
import type { ReplyInput, ReplyResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc, TriggerDoc, threadChannelOf } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { replyMessageId, threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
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
    const answered = await answeredIn(tx, input.threadKey);
    const now = rt.now();
    doc.threadKey = input.threadKey;
    doc.text = input.text;
    doc.status = "pending";
    doc.attempts = 0;
    doc.updatedAt = now;
    doc.createdAt = now;
    doc.key = input.idempotencyKey;
    if (answered !== undefined) Object.assign(doc, answered);
    (await tx.doc(OutboxDoc)).pending.push(messageId);
  }, CTX);
  await rt.failpoint("reply.after-receipt-commit");
  return { receipt: await deliverReceipt(rt, messageId) };
}

// What an answer answers: the Thread's newest Trigger, read in the Receipt's commit so a Trigger received meanwhile is the
// one named. The Thread exists (reply checked it) and its lastTriggerId is written in the same commit as that Trigger, so
// neither read creates a document.
async function answeredIn(tx: Tx, threadKey: string): Promise<{ triggerRef: string; trace?: Record<string, string> } | undefined> {
  const thread = await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null);
  if (thread.lastTriggerId === "") return undefined;
  const source = { entry: thread.entry };
  const trigger = await tx.doc(TriggerDoc, triggerKeyOf(source, thread.lastTriggerId), null);
  if (!trigger.received) return undefined;
  return { triggerRef: triggerRefOf(source, trigger.triggerId), ...(trigger.trace === undefined ? {} : { trace: { ...trigger.trace } }) };
}
