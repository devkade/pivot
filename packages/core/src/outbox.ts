import type { Tx } from "@earendil-works/pi-durable";
import type { SpanAttributes, TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { Receipt } from "./api.ts";
import { type ChannelAPI, type ChannelPost, type ChannelSendResult, postIsAfter, threadKey as makeThreadKey } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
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
    ...(state.dismissedAt !== undefined ? { dismissedAt: state.dismissedAt } : {}),
    ...(state.dismissedBy !== undefined ? { dismissedBy: state.dismissedBy } : {}),
    ...(state.triggerRef !== undefined ? { triggerRef: state.triggerRef } : {}),
  };
}

type Started = { readonly started: false; readonly receipt: Receipt } | { readonly started: true; readonly earlier: number | undefined };
type SendResult = "sent" | "gone" | "failed";

// Sends the text of a pending Receipt through its Channel once and records the answer. A failed send is not an
// error: the Receipt stays pending and the sweeper retries it, and the Channel's own words are kept so the failure can be
// read later. A Receipt that already left pending is final.
// Every send is preceded by a commit that counts the attempt, so a Receipt with attempts > 0 may have reached the
// Channel and the messenger is told so, with the time of the first attempt: a later one that posted nothing must not
// make an old piece on the platform look recent.
// Hold the Thread lock from the silence check through the result commit, so an opening waits for an in-flight reply
// and sees whether it landed. The receipt lock also excludes the sweeper's terminal failure for this messageId.
export const threadSendLock = (threadKey: string): string => `outbox:thread:${threadDocKeyOf(threadKey)}`;

export async function openingBoundary(rt: Runtime, channel: ChannelAPI | undefined, threadKey: string): Promise<string | null | undefined> {
  if (!channel?.latestPost) return undefined;
  try {
    const latest = await channel.latestPost(makeThreadKey(threadKey));
    if (latest === undefined) return undefined;
    if (latest !== null && !postIsAfter(latest.order, null)) return undefined;
    const previous = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(threadKey), CTX);
    const order = latest?.order ?? null;
    return postIsAfter(previous?.lastMessageOrder, order) ? previous?.lastMessageOrder : order;
  } catch (error) {
    rt.reportExtension(error);
    return undefined;
  }
}

export function deliverReceipt(rt: Runtime, messageId: string): Promise<Receipt> {
  return rt.lock(`receipt:${messageId}`, async () => {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (!receipt) throw new Error(`no Receipt ${messageId}`);
    if (receipt.status !== "pending") return toReceipt(messageId, receipt);

    return rt.lock(threadSendLock(receipt.threadKey), () => sendInThread(rt, messageId, receipt));
  });
}

function sendAttributes(messageId: string, receipt: Readonly<ReceiptState>): SpanAttributes {
  return { messageId, ...(receipt.triggerRef === undefined ? {} : { triggerRef: receipt.triggerRef }) };
}

// The receive span and the send span start from async boundaries that never call each other: a link joins the traces.
function linkToTrigger(span: TelemetrySpan, receipt: Readonly<ReceiptState>): void {
  if (receipt.trace !== undefined && span.propagation !== undefined) span.addLink({ context: span.propagation.extract(receipt.trace) });
}

function sendInThread(rt: Runtime, messageId: string, receipt: Readonly<ReceiptState>): Promise<Receipt> {
  return rt.telemetry.startSpan({ name: "pivot.outbox.send", attributes: sendAttributes(messageId, receipt) }, async (span) => { linkToTrigger(span, receipt);
    const opening = isOpeningReceipt(messageId);
    const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
    if (thread?.opening === "pending") return toReceipt(messageId, receipt);
    if (thread?.opening === "failed") {
      return rt.harness.commit(async (tx) => {
        const doc = await tx.doc(ReceiptDoc, messageId, null);
        doc.status = "gone";
        doc.updatedAt = rt.now();
        await removePending(tx, messageId);
        return toReceipt(messageId, doc);
      }, CTX);
    }
    // Even an in-doubt opening must stop here: the Channel's dedupe may post if it finds nothing.
    if (opening && postIsAfter(thread?.lastMessageOrder, receipt.openingAfter)) {
      return rt.harness.commit(async (tx) => dropOpening(tx, messageId, await tx.doc(ReceiptDoc, messageId, null), rt.now()), CTX);
    }
    if (opening && await hasUnconfirmedReply(rt, receipt.threadKey)) return toReceipt(messageId, receipt);
    const channel = thread ? rt.channel(threadChannelOf(thread)) : undefined;
    if (!channel) {
      span.setStatus({ status: "error", error: { name: "NoMessenger", message: "no messenger extension for the thread" } });
      return toReceipt(messageId, receipt);
    }

    const begun = await beginSend(rt, messageId);
    if (!begun.started) return begun.receipt;
    await rt.failpoint("outbox.after-attempt-commit");

    let answer: SendResult = "failed";
    let post: ChannelPost | undefined;
    let failure: string | undefined;
    try {
      const result = await channel.send(
        makeThreadKey(receipt.threadKey),
        receipt.text,
        messageId,
        begun.earlier === undefined ? undefined : { earlierAttemptAt: begun.earlier },
      );
      answer = typeof result === "string" ? result : result.status;
      post = typeof result === "string" ? undefined : result.post;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
      span.setStatus({ status: "error", error: { name: "SendFailed", message: failure } });
    }
    span.setAttributes({ result: answer });
    await rt.failpoint("outbox.after-send");

    const settled = await settleSend(rt, messageId, answer, failure, post);
    if (opening && !receipt.openingDispatched) {
      rt.emit({ kind: "ticket-unanswered", ticketId: messageId.slice(OPENING_PREFIX.length), threadKey: settled.threadKey });
    }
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
  });
}

// Check after acquiring the Thread lock: an earlier send can have reached the Channel without being confirmed.
async function hasUnconfirmedReply(rt: Runtime, threadKey: string): Promise<boolean> {
  const index = await rt.harness.snapshot(OutboxDoc, CTX);
  for (const id of index?.pending ?? []) {
    if (isOpeningReceipt(id)) continue;
    const reply = await rt.harness.snapshot(ReceiptDoc, id, CTX);
    if (reply?.status === "pending" && reply.threadKey === threadKey && reply.attempts > 0) return true;
  }
  return false;
}

function beginSend(rt: Runtime, messageId: string): Promise<Started> {
  return rt.harness.commit(async (tx) => {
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
}

function settleSend(rt: Runtime, messageId: string, answer: SendResult, failure: string | undefined, post: ChannelPost | undefined): Promise<Receipt> {
  return rt.harness.commit(async (tx) => {
    const doc = await tx.doc(ReceiptDoc, messageId, null);
    if (doc.status !== "pending") return toReceipt(messageId, doc);
    doc.updatedAt = rt.now();
    if (isOpeningReceipt(messageId) && !doc.openingDispatched) doc.openingDispatched = true;
    if (answer === "failed") {
      if (failure !== undefined) doc.lastError = failure;
    } else {
      doc.status = answer;
      delete doc.lastError;
      await removePending(tx, messageId);
      if (answer === "sent" && post !== undefined) {
        const thread = await tx.doc(ThreadDoc, threadDocKeyOf(doc.threadKey), null);
        if (thread.threadKey !== "" && postIsAfter(post.order, thread.lastMessageOrder ?? null)) {
          thread.lastMessageAt = post.postedAt;
          thread.lastMessageOrder = post.order;
        }
      }
    }
    return toReceipt(messageId, doc);
  }, CTX);
}

async function dropOpening(tx: Tx, messageId: string, doc: ReceiptState, now: number): Promise<Receipt> {
  doc.status = "gone";
  doc.updatedAt = now;
  delete doc.lastError;
  await removePending(tx, messageId);
  return toReceipt(messageId, doc);
}

async function removePending(tx: Tx, messageId: string): Promise<void> {
  const outbox = await tx.doc(OutboxDoc);
  const index = outbox.pending.indexOf(messageId);
  if (index >= 0) outbox.pending.splice(index, 1);
}

// Reconcile the last attempt without sending again. Returns undefined if another turn already finalized the Receipt.
export function endFailedReceipt(rt: Runtime, messageId: string): Promise<Receipt | undefined> {
  return rt.lock(`receipt:${messageId}`, async () => {
    const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (receipt?.status !== "pending") return undefined;
    return rt.lock(threadSendLock(receipt.threadKey), async () => {
      const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
      if (thread && !(isOpeningReceipt(messageId) && postIsAfter(thread.lastMessageOrder, receipt.openingAfter))) {
        const channel = rt.channel(threadChannelOf(thread));
        let confirmed: Exclude<ChannelSendResult, "gone"> | undefined;
        try {
          confirmed = await channel?.confirmSend?.(
            makeThreadKey(receipt.threadKey), receipt.text, messageId, receipt.firstAttemptAt ?? receipt.lastAttemptAt,
          );
        } catch (error) {
          rt.reportExtension(error);
        }
        if (confirmed !== undefined) {
          return settleSend(rt, messageId, "sent", undefined, typeof confirmed === "string" ? undefined : confirmed.post);
        }
      }
      return finalizeExhausted(rt, messageId);
    });
  }).then((ended) => {
    if (ended?.status !== "failed" && ended?.status !== "sent") return ended;
    rt.emit({
      kind: "receipt",
      messageId,
      threadKey: ended.threadKey,
      result: ended.status,
      attempts: ended.attempts,
      ...(ended.lastError !== undefined ? { error: ended.lastError } : {}),
      final: true,
    });
    return ended;
  });
}

function finalizeExhausted(rt: Runtime, messageId: string): Promise<Receipt | undefined> {
  return rt.harness.commit(async (tx) => {
    const doc = await tx.doc(ReceiptDoc, messageId, null);
    if (doc.status !== "pending") return undefined;
    if (isOpeningReceipt(messageId)) {
      const thread = await tx.doc(ThreadDoc, threadDocKeyOf(doc.threadKey), null);
      if (postIsAfter(thread.lastMessageOrder, doc.openingAfter)) return dropOpening(tx, messageId, doc, rt.now());
    }
    doc.status = "failed";
    await removePending(tx, messageId);
    const outbox = await tx.doc(OutboxDoc);
    outbox.failed = [...(outbox.failed ?? []).filter((id) => id !== messageId), messageId].slice(-OUTBOX_FAILED_KEPT);
    return toReceipt(messageId, doc);
  }, CTX);
}

// A person closes a `failed` Receipt they have seen. Only the outbox's `failed` list puts it on the health board, so
// leaving that list is the whole close; the Receipt, its text and its status stay, and nothing is sent.
export function dismissReceipt(rt: Runtime, messageId: string, by: string): Promise<Receipt> {
  if (by.trim() === "") return Promise.reject(new CoreError("invalid_input", "dismissReceipt: by is empty"));
  return rt.lock(`receipt:${messageId}`, async () => {
    const found = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
    if (!found || found.threadKey === "") throw new CoreError("invalid_input", `dismissReceipt: no Receipt ${messageId}`);
    if (found.status !== "failed") throw new CoreError("invalid_input", `dismissReceipt: Receipt ${messageId} is ${found.status}, not failed`);
    return rt.harness.commit(async (tx) => {
      const doc = await tx.doc(ReceiptDoc, messageId, null);
      if (doc.dismissedAt === undefined) {
        doc.dismissedAt = rt.now();
        doc.dismissedBy = by;
      }
      const outbox = await tx.doc(OutboxDoc);
      if (outbox.failed?.includes(messageId)) outbox.failed = outbox.failed.filter((id) => id !== messageId);
      return toReceipt(messageId, doc);
    }, CTX);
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
// The held list controls when a line can enter the outbox. `deliverReceipt` decides whether it may go out, even on a
// retry. A heard Thread need not stay on the held list for the rest of the delay.
export function sweepOpenings(rt: Runtime, deferredThreads?: ReadonlySet<string>): Promise<OpeningCounts> {
  return rt.lock("openings", () =>
    rt.telemetry.startSpan({ name: "pivot.outbox.opening" }, async (span) => {
      const index = await rt.harness.snapshot(OutboxDoc, CTX);
      const held = [...(index?.opening ?? [])];
      const counts = { sent: 0, dropped: 0, waiting: 0 };
      const delay = rt.options.openNoticeDelayMs ?? OPEN_NOTICE_DELAY_MS;
      for (const messageId of held) {
        const receipt = await rt.harness.snapshot(ReceiptDoc, messageId, CTX);
        if (receipt?.status !== "pending") {
          await releaseOpening(rt, messageId, false);
          counts.dropped += 1;
          continue;
        }
        const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(receipt.threadKey), CTX);
        const shouldWait = deferredThreads?.has(receipt.threadKey) || rt.now() - receipt.createdAt < delay;
        if (shouldWait && !postIsAfter(thread?.lastMessageOrder, receipt.openingAfter)) {
          counts.waiting += 1;
          continue;
        }
        await releaseOpening(rt, messageId, true);
        const delivered = await deliverReceipt(rt, messageId);
        if (delivered.status === "sent") counts.sent += 1;
        else if (delivered.status === "gone") counts.dropped += 1;
      }
      span.setAttributes(counts);
      return counts;
    }),
  );
}

// The messageId of an opening line is `open:<ticketId>` (ids.ts `openingMessageId`).
const OPENING_PREFIX = "open:";
export const isOpeningReceipt = (messageId: string): boolean => messageId.startsWith(OPENING_PREFIX);

// Takes one line out of the held list, queuing it for delivery if its Receipt is still pending.
function releaseOpening(rt: Runtime, messageId: string, queue: boolean): Promise<void> {
  return rt.harness.commit(async (tx) => {
    const outbox = await tx.doc(OutboxDoc);
    outbox.opening = (outbox.opening ?? []).filter((id) => id !== messageId);
    if (queue && !outbox.pending.includes(messageId)) outbox.pending.push(messageId);
  }, CTX);
}
