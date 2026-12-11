// The one deploy-time sweep: every Report already waiting when the Inbox got handling is marked handled, once. The owner
// chose this over asking a person to press "보고 모두 처리" on the seventeen that had piled up (decisions.md, round 1,
// item 6). Later Reports start unhandled, because the line is drawn at the time this ran, not at each read.
//
// Content-detected, so a clean second open finds `migratedAt` and writes nothing. It runs after the Harness opens and
// before Main does, so no run can see a half-marked Inbox.

import type { Harness } from "@earendil-works/pi-durable";
import type { ReportState } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { endingOf } from "./attention.ts";
import { InboxMarksDoc, type InboxMarkState } from "./docs.ts";
import type { ReadRuntime } from "./runtime-context.ts";
import { allTicketsRead, inputOf, type TicketPair } from "./ticket-lookup.ts";
import { ticketView } from "./ticket-view.ts";

export async function migrateInboxMarks(harness: Harness, now: number): Promise<void> {
  const state = await harness.snapshot(InboxMarksDoc, CTX);
  // `undefined` is a store that never wrote the document; `null` is one written before the sweep ran.
  if (state !== undefined && state.migratedAt !== null) return;
  const rt: ReadRuntime = { harness, now: () => now };
  // One period per Ticket, newest first in `allTicketsRead`; later periods overwrite earlier ones.
  const newest = new Map<string, TicketPair>();
  for (const pair of await allTicketsRead(harness)) newest.set(inputOf(pair.record).ticketId, pair);
  const marks: Record<string, InboxMarkState> = { ...(state?.marks ?? {}) };
  for (const { record, generations } of newest.values()) {
    const view = await ticketView(rt, record, generations);
    const reported = view.latestReport;
    if (reported === undefined || endingOf(reported.state) === undefined) continue;
    const mark = marks[view.ticketId];
    // A mark written before the sweep (a document this build wrote, then the sweep never finished) keeps its handling.
    if (mark !== undefined && mark.handled !== null) continue;
    const ref = { ...(reported.seq === undefined ? {} : { seq: reported.seq }), receivedAt: reported.receivedAt };
    marks[view.ticketId] = {
      seen: ref,
      handled: { ...ref, state: reported.state as ReportState, text: reported.text, at: now, how: "bulk" },
      aside: mark?.aside ?? [],
    };
  }
  await harness.commit(async (tx) => {
    const doc = await tx.doc(InboxMarksDoc);
    doc.marks = marks;
    doc.migratedAt = now;
  }, CTX);
}
