import type { Harness, Tx } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketIndexDoc, TicketRecordDoc } from "./docs.ts";
import { ticketIdFrom } from "./slug.ts";
import { periodsIn } from "./ticket-lookup.ts";

export const TITLE_MAX = 64;

/** The same source label for a Ticket view and each of its waiting questions. */
export function ticketIdentity(input: { ticketId: string; title?: string; brief: string }, number: number | undefined) {
  return { ticketId: input.ticketId, displayId: number === undefined ? "Ticket" : `T-${number}`, title: shortTitle(input.title, input.brief) };
}

/** Grammar and language need a model; the boundary enforces the measurable size contract. */
export function shortTitle(value: string | undefined, languageHint = ""): string {
  const title = value?.trim().replace(/\s+/gu, " ") ?? "";
  const words = title.split(" ");
  if (title.length <= TITLE_MAX && words.length >= 2 && words.length <= 5 && !/[\n\r/\\]|https?:/u.test(value ?? "")) return title;
  return /[가-힣]/u.test(languageHint || title) ? "티켓 작업 보고" : "Ticket work report";
}

/** Allocated inside the same transaction as creation; never reused even if an index entry is removed. */
export async function numberIn(tx: Tx, ticketId: string): Promise<number> {
  const record = await tx.doc(TicketRecordDoc, ticketId, null);
  if (record.number !== undefined) return record.number;
  const index = await tx.doc(TicketIndexDoc);
  const number = index.nextNumber ?? 1;
  index.nextNumber = number + 1;
  record.number = number;
  return number;
}

export async function shownIn(tx: Tx, ticketId: string): Promise<string> {
  return `T-${await numberIn(tx, ticketId)}`;
}

/** Backfill by first task id (creation order), not a scan's order or the latest resumed generation. */
export async function migrateTicketNumbers(harness: Harness): Promise<void> {
  await harness.commit(async (tx) => {
    const index = await tx.doc(TicketIndexDoc);
    let next = index.nextNumber ?? 1;
    const missing: string[] = [];
    for (const id of index.ticketIds) {
      const record = await tx.doc(TicketRecordDoc, id, null);
      next = Math.max(next, (record.number ?? 0) + 1);
      if (record.number === undefined) missing.push(id);
    }
    index.nextNumber = next;
    const ordered = await Promise.all(missing.map(async (id) => ({ id, first: (await periodsIn(tx, id))[0]?.id ?? 0 })));
    ordered.sort((a, b) => Number(a.first) - Number(b.first) || a.id.localeCompare(b.id));
    for (const { id } of ordered) await numberIn(tx, id);
  }, CTX);
}

export async function resolveTicketId(harness: Harness, shown: string): Promise<string> {
  if (typeof shown !== "string") return shown;
  const match = /^T-([1-9]\d*)$/iu.exec(shown.trim());
  if (match === null) return ticketIdFrom(shown);
  const index = await harness.snapshot(TicketIndexDoc, CTX);
  for (const id of index?.ticketIds ?? []) {
    const record = await harness.snapshot(TicketRecordDoc, id, CTX);
    if (record?.number === Number(match[1])) return id;
  }
  return shown;
}
