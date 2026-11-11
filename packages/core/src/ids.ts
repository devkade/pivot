import { createHash } from "node:crypto";
import type { SourceInstance } from "@pivot/extension-api";

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

/** `sha256(JSON.stringify([extension, instance, triggerId, index]))`, first 16 hex chars. */
export function ticketIdOf(source: SourceInstance, triggerId: string, index: number): string {
  return sha256(JSON.stringify([source.extension, source.instance, triggerId, index])).slice(0, 16);
}

export function sourceKeyOf(source: SourceInstance): string {
  return sha256(JSON.stringify([source.extension, source.instance])).slice(0, 16);
}

export function triggerKeyOf(source: SourceInstance, triggerId: string): string {
  return sha256(JSON.stringify([source.extension, source.instance, triggerId])).slice(0, 16);
}

/** The delivery ledger key of a Trigger handed to a Ticket's Executor (one key per Trigger, so a repeat never runs twice). */
export function deliverKeyOf(source: SourceInstance, triggerId: string): string {
  return `trigger:${triggerKeyOf(source, triggerId)}`;
}

export function triggerRefOf(source: SourceInstance, triggerId: string): string {
  return `${source.extension}:${source.instance}:${triggerId}`;
}

/** Splits at the first two colons, so a triggerId may contain colons but an extension or instance name may not. */
export function parseTriggerRef(ref: string): { source: SourceInstance; triggerId: string } | undefined {
  const first = ref.indexOf(":");
  const second = first < 0 ? -1 : ref.indexOf(":", first + 1);
  if (first <= 0 || second <= first + 1 || second === ref.length - 1) return undefined;
  return {
    source: { extension: ref.slice(0, first), instance: ref.slice(first + 1, second) },
    triggerId: ref.slice(second + 1),
  };
}

export function threadDocKeyOf(threadKey: string): string {
  return sha256(threadKey).slice(0, 32);
}

export function ackMessageId(ticketId: string): string {
  return `ack:${ticketId}`;
}

export function replyMessageId(idempotencyKey: string): string {
  return `r_${sha256(idempotencyKey).slice(0, 22)}`;
}
