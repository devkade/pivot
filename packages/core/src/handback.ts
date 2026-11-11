import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { Trigger } from "@pivot/extension-api";
import type { HandbackInput, HandbackResult } from "./api.ts";
import { attachableOf, candidateLines, candidatesIn, type Candidate, type Found } from "./candidates.ts";
import { CTX } from "./ctx.ts";
import { triggerFromState } from "./create-ticket.ts";
import { ThreadDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc, type TicketStateValue, type TriggerState } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { answerLine } from "./messages.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf, isEnded } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

// A reason is one sentence, not a report: this is roughly two long sentences of room, well under QUESTION_MAX (2000).
export const REASON_MAX = 240;

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

function validate(input: HandbackInput): void {
  const ok =
    typeof input === "object" &&
    input !== null &&
    nonEmpty(input.ticketId) &&
    nonEmpty(input.source?.extension) &&
    nonEmpty(input.source?.instance) &&
    nonEmpty(input.triggerId) &&
    typeof input.reason === "string" &&
    input.reason.trim() !== "";
  if (!ok) throw new CoreError("invalid_input", "handback: ticketId, source, triggerId and a one-sentence reason are required");
  if (input.reason.trim().length > REASON_MAX) throw new CoreError("invalid_input", `handback: reason is longer than ${REASON_MAX} characters; keep it to one sentence`);
}

// The same two blocks `receive`'s relay puts first (test/kit.ts's parseTrigger, test/follow-format.ts's parseCandidates),
// plus the handback's own reason, so the Main Session reads one shape whichever path put the Trigger in front of it.
function handbackText(trigger: Trigger, ticketId: string, reason: string, candidates: readonly Candidate[], canAttach: boolean, hasMessenger: boolean, replyGuard: boolean): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  const [primary, ...others] = trigger.threadKeys;
  const lines = [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${primary}`,
    `handed back by ticket ${ticketId}: ${reason}`,
    `addressed to Pivot: ${trigger.addressed ? "yes" : "no"}`,
    answerLine(primary, hasMessenger, replyGuard),
  ];
  if (others.length > 0) lines.push(`also in threads: ${others.join(", ")}`);
  lines.push(...candidateLines(candidates, { canAttach }));
  lines.push("", trigger.text);
  return lines.join("\n");
}

type Step = { readonly kind: "recorded" | "handed-back"; readonly result: HandbackResult };

export type ReleasedCard = {
  readonly trigger: Trigger;
  readonly candidates: readonly Candidate[];
  readonly canAttach: boolean;
  readonly hasMessenger: boolean;
};

// Whether this Ticket may still give this Trigger back to the Main Session, read off the Trigger's own session-scoped
// record and nothing else. This is the whole release rule (F4e, `verification/fanout/FanOutRelease.tla`): the four
// sites that release used to take their own reading from three records that could disagree, and every instance of that
// class the model found was one of those readings being older than the Trigger's own. Three things are asked:
//   - no run that held it reported (`reported`, the write-once terminal fact the completing settle writes);
//   - this Ticket still holds it: fan-out's Disposition names this Ticket, or, for a Trigger the Main Session itself
//     delivered (which fan-out never owns and the model does not represent), a delivery record for this Ticket exists;
//   - that delivery record was not already cancelled by a handback.
// `TicketThreadsDoc.pending` finds candidates and never decides: a key no release may act on is simply refused here.
function releasable(trigger: TriggerState, ticketId: string): boolean {
  if (!trigger.received || trigger.reported !== undefined) return false;
  const delivered = trigger.delivered ?? [];
  const disposition = trigger.disposition;
  const held = disposition !== null && disposition.kind === "ticket" ? disposition.ticketId === ticketId : delivered.some((entry) => entry.ticketId === ticketId);
  return held && !delivered.some((entry) => entry.ticketId === ticketId && entry.handback !== undefined);
}

// The write half of the same fact, in the commit that records the Report that ends a period: every Trigger fan-out
// handed that period's run is the period's own delivery ledger, plus the Trigger its `TicketInput.resume` carries
// (`deliver`'s resumed branch bakes the text into the input and writes no ledger entry, which is F4e's seed), unless a
// release already marked that text inert. A Trigger the Main Session routed itself keeps its own agency and is left
// out; fan-out owns none of it, and the release rule never reads it.
//
// F4g: this is the Report's own commit and not the settle that seals the period, because the two can come apart. The
// seal can be cut off until the harness's restart limit ends the period `faulted`, and the commit that ends a task
// retires its task-scoped documents, so the recorded result and the ledger below are both unreadable afterwards and
// no later boot can tell that period from one that never reported. Nothing can be handed to a period whose result is
// recorded (`deliver`'s `kind: "wait"`), so the set marked here is the one the seal would have marked, one commit
// earlier and on records that outlive the period.
export async function markReported(tx: Tx, input: TicketInput, state: TicketStateValue, at: number): Promise<void> {
  const keys = (state.deliveries ?? []).flatMap((delivery) => (delivery.key.startsWith("trigger:") ? [delivery.key.slice("trigger:".length)] : []));
  const resume = state.resumeSuppressed === true ? undefined : input.resume;
  if (resume) {
    const key = triggerKeyOf(resume.source, resume.triggerId);
    if (!keys.includes(key)) keys.push(key);
  }
  for (const key of keys) {
    const trigger = await tx.doc(TriggerDoc, key, null);
    const disposition = trigger.disposition;
    if (!trigger.received || disposition === null || disposition.kind !== "ticket" || disposition.ticketId !== input.ticketId) continue;
    trigger.reported ??= { ticketId: input.ticketId, at };
  }
}

// The record half of giving a Trigger back to Main: clears the delivery ledger entry this release cancels, carries the
// Disposition's started/delivered forward, and gathers the candidates a fresh relay needs. Shared by `handback` (an
// Executor's own call, with its one-sentence reason), every path that ends a period without one (F3's release, whose
// reason is the system's own sentence), and F4b's reconciliation of a hand-over a crash stopped before `deliver` ever
// ran, so the three cannot drift on what a release does to the records. `recorded` is this Ticket's delivery entry
// where one exists; F4b's caller has none at all, since its crash fell before `deliver` ever wrote that entry, so this
// also accepts `undefined` and skips the ledger-entry work that only applies once a delivery actually landed.
// `releasable` above is checked here, once, for every caller: `undefined` comes back when the Trigger is not this
// Ticket's to release and nothing at all is written. Only the relay text differs between the callers, so building and
// submitting it stays theirs.
export async function releaseRecord(
  tx: Tx,
  rt: Runtime,
  trigger: TriggerState,
  ticketId: string,
  key: string,
  recorded: TriggerState["delivered"][number] | undefined,
  reason: string,
  openState: TicketStateValue | undefined,
  openInput: TicketInput | undefined,
): Promise<ReleasedCard | undefined> {
  if (!releasable(trigger, ticketId)) return undefined;
  const threads = [];
  for (const threadKey of trigger.threadKeys) threads.push(await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null));
  const referenceThreads = [];
  for (const referenceKey of trigger.references) referenceThreads.push(await tx.doc(ThreadDoc, threadDocKeyOf(referenceKey), null));

  const found: Found[] = [];
  for (const thread of threads) {
    for (const { ticketId: foundId, kind, at } of thread.subscriptions) {
      found.push({ ticketId: foundId, via: kind === "start" ? "start-thread" : "attached-thread", at });
    }
  }
  for (const thread of referenceThreads) {
    for (const { ticketId: foundId, at } of thread.subscriptions) found.push({ ticketId: foundId, via: "reference", at });
  }
  const candidates = await candidatesIn(tx, found);
  const candidateIds = candidates.map((candidate) => candidate.ticketId);

  if (recorded) recorded.handback = { reason, at: rt.now() };
  // F3b's reverse index: every release (handback, a stop's stranded sweep, Recovery's own faulted-period pass, or
  // F4b's crashed-hand-over reconciliation) is this key's last use, so it comes out here too, the one place all four
  // funnel through, or the index would grow for ever.
  const pending = (await tx.doc(TicketThreadsDoc, ticketId, null)).pending;
  const pendingIndex = pending.indexOf(key);
  if (pendingIndex >= 0) pending.splice(pendingIndex, 1);
  // The delivery ledger entry this release cancels: gone, so a reopen (whose `rt.driven` starts empty) never hands the
  // same text to an Executor again; only the extension's own key dedupe guarded against that before.
  if (openState) {
    openState.deliveries ??= [];
    const index = openState.deliveries.findIndex((entry) => entry.key === `trigger:${key}`);
    if (index >= 0) openState.deliveries.splice(index, 1);
    // The same Trigger can instead be baked into this open period's own `TicketInput.resume` (a hand-over that
    // `deliver` completed only after the period it targeted had already ended): that input cannot be rewritten, so
    // `assignmentOf` is told through this flag instead, and a reopen or Recovery reads `input.brief` in its place.
    const resume = openInput?.resume;
    if (resume && triggerKeyOf(resume.source, resume.triggerId) === key) openState.resumeSuppressed = true;
  }

  // Carries forward what the Trigger's Disposition already recorded (other Tickets it started or was delivered to):
  // a fresh `started: [], delivered: []` would erase that record, not just this Ticket's custody of it.
  const prior = trigger.disposition;
  const priorStarted = prior !== null && prior.kind === "main-session" ? prior.started : [];
  const priorDelivered = prior !== null && prior.kind === "main-session" ? (prior.delivered ?? []) : [];
  trigger.disposition = { kind: "main-session", candidates: candidateIds, started: [...priorStarted], delivered: [...priorDelivered] };

  const messenger = rt.messenger(trigger.source.extension);
  return {
    trigger: triggerFromState(trigger),
    candidates,
    canAttach: attachableOf(messenger, trigger.threadKeys[0]!),
    hasMessenger: messenger !== undefined,
  };
}

export function handback(rt: Runtime, input: HandbackInput): Promise<HandbackResult> {
  validate(input);
  // Gated the same way F1's hand-over is: off (the default) is today's Pivot, byte for byte. The tool stays
  // registered either way; an Executor that calls it with the switch off gets this refusal instead of silent no-op.
  if (rt.options.routing?.fanout !== true) {
    throw new CoreError("fanout_off", "handback: routing.fanout is off; the fan-out experiment's handback is not available");
  }
  const { ticketId } = input;
  const reason = input.reason.trim();
  const key = triggerKeyOf(input.source, input.triggerId);
  return rt.telemetry.startSpan({ name: "pivot.handback", attributes: { ticketId } }, async (span) => {
    // The same per-Ticket lock `deliver`, `stop` and `retry` take, around the whole command: without it, a handback
    // could requeue the Trigger to Main while a `deliver` already in flight for this Ticket was still driving its
    // ledger, and Main and the Executor would briefly both hold it.
    const step = await rt.lock(ticketId, () =>
      rt.harness.commit(async (tx): Promise<Step> => {
        // Read phase: every table read comes before the first write.
        const trigger = await tx.doc(TriggerDoc, key, null);
        if (!trigger.received) throw new CoreError("unknown_trigger", "handback: the Trigger was never received");
        trigger.delivered ??= [];
        const recorded = trigger.delivered.find((entry) => entry.ticketId === ticketId);
        if (!recorded) throw new CoreError("invalid_input", `handback: the Trigger was never delivered to ticket ${ticketId}`);
        if (recorded.handback) {
          // `deliver`'s own `recorded` replay returns what the first call produced instead of erroring; a `replay: "safe"`
          // tool rerun must do the same. A different reason for an already-handed-back Trigger is still refused.
          if (recorded.handback.reason === reason) return { kind: "recorded", result: { ticketId } };
          throw new CoreError("already_handed_back", `handback: ticket ${ticketId} already handed this Trigger back`);
        }

        const openRecord = await findTicketIn(tx, ticketId);
        const openState = openRecord && !isEnded(openRecord) ? await tx.doc(TicketStateDoc, openRecord.id as TaskId) : undefined;
        const openInput = openState ? inputOf(openRecord!) : undefined;
        // What Main reads: the slug-id the Ticket goes by, not the bare key (slug.ts). Absent record: the id it was called with.
        const shown = openRecord === undefined ? ticketId : displayIdOf(ticketId, slugOfTicket(inputOf(openRecord)));
        const released = await releaseRecord(tx, rt, trigger, ticketId, key, recorded, reason, openState, openInput);
        // The same condition every other release site reads (`releasable`): the Executor is holding a Trigger a period
        // of this Ticket was handed and then reported on, so the Main Session already has its answer coming (F4e).
        if (!released) {
          throw new CoreError("trigger_reported", `handback: ticket ${ticketId} already reported on this Trigger; it is settled, not the Ticket's to hand back`);
        }

        await rt.root.submit(tx, {
          type: "input",
          content: handbackText(released.trigger, shown, reason, released.candidates, released.canAttach, released.hasMessenger, rt.options.replyGuard === true),
          requestId: `handback:${key}:${ticketId}`,
          whenBusy: "followUp",
          entry: {
            kind: "pivot.trigger",
            data: { triggerRef: triggerRefOf(input.source, input.triggerId), threadKey: trigger.threadKeys[0]!, text: trigger.text },
          },
        });
        return { kind: "handed-back", result: { ticketId } };
      }, CTX),
    );

    if (step.kind !== "recorded") {
      rt.emit({ kind: "disposition", source: input.source, triggerId: input.triggerId, outcome: "handback", ticketIds: [ticketId] });
      // The record and the relay to Main land atomically in the commit above; this marks the window a crash right after
      // leaves open, where the caller never learns the commit landed. Recovery needs no release step of its own: the
      // submitted relay is already durable, and the next open resumes it like any other input (F4).
      await rt.failpoint("handback.after-commit");
    }
    span.setAttributes({ ticketId });
    return step.result;
  });
}
