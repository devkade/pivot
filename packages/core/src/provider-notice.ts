// Tells a person, without a model call, that a model provider is limited, refused access, or answering again (#543).
//
// The Watchdog's notices reach the person through Main, and Main cannot answer while its provider is refusing the
// request. This notice is written straight into Main's conversation as a display-only entry (the Console reads it in
// the user's home view, live and after a restart, without spending a model turn) and, when a messenger is configured,
// into its home thread as an ordinary outbox Receipt. One notice per episode and one for its recovery. The wording is
// fixed: the provider id, what is affected and the next time or what to fix, never the provider's error text, which
// can carry account or request details.
import { createHash } from "node:crypto";
import { entryId, formatTime, type EntryId } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { OutboxDoc, ReceiptDoc, ThreadDoc } from "./docs.ts";
import { threadDocKeyOf } from "./ids.ts";
import { deliverReceipt } from "./outbox.ts";
import type { ProviderLimitNotice } from "./provider-limit.ts";
import type { Runtime } from "./runtime-context.ts";

/** The sentence that names what the provider is doing: fixed words, no provider text. */
export function providerNoticeText(notice: ProviderLimitNotice, timeZone: string): string {
  if (notice.kind === "recovered") {
    return `Pivot: the model provider "${notice.provider}" is answering again. Work that was waiting continues.`;
  }
  const affected = notice.affected === "main" ? "Main" : notice.affected === "ticket" ? "a Ticket" : "Main and Tickets";
  if (notice.kind === "failed") {
    const refusal =
      notice.reason === "organization"
        ? "refused the request: this account or organization does not allow the current sign-in"
        : notice.reason === "authentication"
          ? "refused the request: the configured login or API key was not accepted"
          : "refused the request: this account is not allowed to use it";
    return `Pivot: the model provider "${notice.provider}" ${refusal}. Affected: ${affected}. Check the provider login or API key in Pi, then send a new message. This request is not retried automatically.`;
  }
  const reason = notice.reason === "rate-limited" ? "rate-limited" : "overloaded";
  const next = formatTime(notice.nextTryAt, timeZone).slice(11, 16);
  return `Pivot: the model provider "${notice.provider}" is ${reason}. Affected: ${affected}. The next try is at ${next}. Waiting work resumes then; nothing is lost.`;
}

// One stable message id per notice, so a repeated commit or a resent Receipt never posts twice.
function noticeMessageId(notice: ProviderLimitNotice): string {
  const key = notice.kind === "failed" ? [notice.kind, notice.provider, notice.reason, notice.since] : [notice.kind, notice.provider, notice.since];
  return `p_${createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 22)}`;
}

// Where this core sends a notice without a model call: `composed.homeChannel`, else the single messenger entry.
function noticeChannelOf(rt: Runtime): { readonly entry: EntryId; readonly channel: NonNullable<ReturnType<Runtime["channel"]>> } | undefined {
  const home = rt.homeChannel() ?? (rt.options.messengers.length === 1 ? rt.options.messengers[0] : undefined);
  if (home === undefined) return undefined;
  const channel = rt.channel(home);
  return channel === undefined ? undefined : { entry: entryId(home), channel };
}

/**
 * One lifecycle event, one visible entry in Console Main (even with no messenger configured), and when a messenger is
 * configured, one message in its home thread. A missing messenger is not an error: the Console still gets the notice.
 */
export async function announceProviderLimit(rt: Runtime, notice: ProviderLimitNotice): Promise<void> {
  rt.emit(
    notice.kind === "limited"
      ? { kind: "provider-limited", provider: notice.provider, reason: notice.reason, nextTryAt: notice.nextTryAt }
      : notice.kind === "failed"
        ? { kind: "provider-failed", provider: notice.provider, reason: notice.reason }
        : { kind: "provider-recovered", provider: notice.provider },
  );
  const messageId = noticeMessageId(notice);
  const text = providerNoticeText(notice, rt.timeZone);
  const now = rt.now();
  // A display-only write: visible at once even while Main is busy or failing, never part of the model's context and never
  // a model call. The fixed request id makes a replayed notice a no-op in Durable.
  await rt.root.submit(
    {
      type: "write",
      requestId: `provider-notice:${messageId}`,
      entry: { kind: "pivot.provider-notice", data: { kind: notice.kind, text, at: now } },
    },
    CTX,
  );
  const target = noticeChannelOf(rt);
  if (target === undefined) return;
  const threadKey = target.channel.homeThread();
  await rt.harness.commit(async (tx) => {
    const thread = await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null);
    if (thread.threadKey === "") {
      thread.threadKey = threadKey;
      thread.entry = target.entry;
    }
    const receipt = await tx.doc(ReceiptDoc, messageId, null);
    if (receipt.threadKey !== "") return;
    receipt.threadKey = threadKey;
    receipt.text = text;
    receipt.status = "pending";
    receipt.attempts = 0;
    receipt.updatedAt = now;
    receipt.createdAt = now;
    const outbox = await tx.doc(OutboxDoc);
    if (!outbox.pending.includes(messageId)) outbox.pending.push(messageId);
  }, CTX);
  await deliverReceipt(rt, messageId);
}
