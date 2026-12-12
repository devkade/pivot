import { createHash } from "node:crypto";
import type { SourceInstance } from "@pivot/extension-api";

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

/** `sha256(JSON.stringify([entry, triggerId, index]))`, first 16 hex chars. */
export function ticketIdOf(source: SourceInstance, triggerId: string, index: number): string {
  return sha256(JSON.stringify([source.entry, triggerId, index])).slice(0, 16);
}

export function sourceKeyOf(source: SourceInstance): string {
  return sha256(JSON.stringify([source.entry])).slice(0, 16);
}

export function triggerKeyOf(source: SourceInstance, triggerId: string): string {
  return sha256(JSON.stringify([source.entry, triggerId])).slice(0, 16);
}

/** The store document of one (entry, key) pair. The entry is inside the hash, so one entry cannot name another's key. */
export function extensionStateKeyOf(entry: string, key: string): string {
  return sha256(JSON.stringify([entry, key])).slice(0, 32);
}

/** The delivery ledger key of a Trigger handed to a Ticket's Executor (one key per Trigger, so a repeat never runs twice). */
export function deliverKeyOf(source: SourceInstance, triggerId: string): string {
  return `trigger:${triggerKeyOf(source, triggerId)}`;
}

export function triggerRefOf(source: SourceInstance, triggerId: string): string {
  return `${source.entry}:${triggerId}`;
}

/**
 * Splits at the first colon, so a triggerId may contain colons but an entry id may not (its charset refuses one).
 * `resolveLegacy`, when given, is tried first: a conversation entry written before 03's migration (messages.ts,
 * tools.ts) may still hold the old three-part form (`extension:instance:triggerId`), which the migration does not
 * rewrite (entries are immutable history). When the ref's first part names a legacy extension, and a second colon
 * splits off an `instance` segment, the ref is read as that form and `instance` is dropped; otherwise it is the
 * current one-colon form.
 */
export function parseTriggerRef(ref: string, resolveLegacy?: (name: string) => string | undefined): { source: SourceInstance; triggerId: string } | undefined {
  const first = ref.indexOf(":");
  if (first <= 0 || first === ref.length - 1) return undefined;
  const firstPart = ref.slice(0, first);
  const legacyEntry = resolveLegacy?.(firstPart);
  if (legacyEntry !== undefined) {
    const second = ref.indexOf(":", first + 1);
    if (second > first + 1 && second < ref.length - 1) {
      return { source: { entry: legacyEntry as SourceInstance["entry"] }, triggerId: ref.slice(second + 1) };
    }
  }
  return {
    source: { entry: firstPart as SourceInstance["entry"] },
    triggerId: ref.slice(first + 1),
  };
}

export function threadDocKeyOf(threadKey: string): string {
  return sha256(threadKey).slice(0, 32);
}

// The held opening line of a Ticket's Thread (`create-ticket.ts`): `open:<ticketId>`. Nothing sends it unless the Thread
// is still silent OPEN_NOTICE_DELAY_MS after the Ticket opened (outbox.ts `sweepOpenings`); Main's own reply ends it
// `gone` instead. It is not the removed start ack: see the comment on `messages.ts`'s `openingText`.
export function openingMessageId(ticketId: string): string {
  return `open:${ticketId}`;
}

export function replyMessageId(idempotencyKey: string): string {
  return `r_${sha256(idempotencyKey).slice(0, 22)}`;
}
