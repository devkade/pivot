import type { Tx } from "@earendil-works/pi-durable";
import type { ReplyInput, ReplyResult } from "./api.ts";
import { cardMarker, type EntryId } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { currentMainBatch } from "./main-questions.ts";
import { cardOf, renderQuestionCard } from "./question-card.ts";
import { MainQuestionsDoc, OutboxDoc, ReceiptDoc, ThreadDoc, type ThreadState, TriggerDoc, threadChannelOf } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { replyMessageId, threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { deliverReceipt } from "./outbox.ts";
import type { Runtime } from "./runtime-context.ts";

export async function reply(rt: Runtime, input: ReplyInput): Promise<ReplyResult> {
  if (
    typeof input?.threadKey !== "string" ||
    input.threadKey === "" ||
    (input.questionRef === undefined ? typeof input.text !== "string" || input.text === "" :
      input.text !== undefined || !/^main:ask:[1-9]\d*$/.test(input.questionRef) || input.idempotencyKey !== `relay:${input.questionRef}`) ||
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
  const candidate = await newestTrigger(rt, thread);
  await rt.harness.commit(async (tx) => {
    const doc = await tx.doc(ReceiptDoc, messageId, null);
    if (doc.threadKey !== "") {
      if (input.questionRef && doc.threadKey !== input.threadKey) throw new CoreError("invalid_input", "wrong question destination");
      return;
    }
    let text: string;
    if (input.questionRef !== undefined) {
      const pv = Number(input.questionRef.split(":").at(-1));
      const questions = currentMainBatch(await tx.doc(MainQuestionsDoc), pv, input.threadKey);
      if (!questions.length) throw new CoreError("invalid_input", "questionRef is stale or belongs to another thread");
      text = `${renderQuestionCard(cardOf(questions, questions[0]?.context ? { context: questions[0].context } : {})).text}\n${cardMarker({ scope: "main" }, pv)}`;
    } else text = input.text;
    const answered = await answeredIn(tx, input.threadKey, candidate);
    const now = rt.now();
    doc.threadKey = input.threadKey;
    doc.text = text;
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

type Answered = { readonly lastTriggerId: string; readonly entry: EntryId; readonly link: { triggerRef: string; trace?: Record<string, string> } };

// What an answer answers: the Thread's newest Trigger, under the Source that sent it (a follow-up from another Source is
// filed under that Source). Read as a snapshot, because tx.doc would create a Trigger document that is not there.
async function newestTrigger(rt: Runtime, thread: Readonly<ThreadState>): Promise<Answered | undefined> {
  if (thread.lastTriggerId === "") return undefined;
  const entry = thread.lastTriggerEntry ?? thread.entry;
  const trigger = await rt.harness.snapshot(TriggerDoc, triggerKeyOf({ entry }, thread.lastTriggerId), CTX);
  if (trigger?.received !== true) return undefined;
  return { lastTriggerId: thread.lastTriggerId, entry, link: { triggerRef: triggerRefOf({ entry }, trigger.triggerId), ...(trigger.trace === undefined ? {} : { trace: { ...trigger.trace } }) } };
}

// The Thread re-read in the Receipt's commit: the link holds only if no newer Trigger arrived since the snapshot.
async function answeredIn(tx: Tx, threadKey: string, candidate: Answered | undefined): Promise<Answered["link"] | undefined> {
  if (candidate === undefined) return undefined;
  const thread = await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null);
  const same = thread.lastTriggerId === candidate.lastTriggerId && (thread.lastTriggerEntry ?? thread.entry) === candidate.entry;
  return same ? candidate.link : undefined;
}
