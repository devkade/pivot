import type { JsonObject, TaskId, Tx } from "@earendil-works/pi-durable";
import type { Disposition, ReceiveOptions, ReceiveResult } from "./api.ts";
import type { MessengerExtension, Trigger } from "@pivot/extension-api";
import { attachableOf, candidateLines, candidatesIn, referencesOf, type Candidate, type Found } from "./candidates.ts";
import { CTX } from "./ctx.ts";
import { deliver, deliverLanded } from "./deliver.ts";
import { type DispositionState, ThreadDoc, TicketStateDoc, TicketThreadsDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { answerLine, executorsLine, handoverNoticeText } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";
import { upsertCursor } from "./source-cursors.ts";
import { endedOf, periodsIn } from "./ticket-lookup.ts";

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

function validate(trigger: Trigger): void {
  const ok =
    typeof trigger === "object" &&
    trigger !== null &&
    nonEmpty(trigger.source?.extension) &&
    nonEmpty(trigger.source?.instance) &&
    nonEmpty(trigger.triggerId) &&
    Array.isArray(trigger.threadKeys) &&
    trigger.threadKeys.length > 0 &&
    trigger.threadKeys.every(nonEmpty) &&
    nonEmpty(trigger.author?.id) &&
    typeof trigger.text === "string" &&
    typeof trigger.addressed === "boolean" &&
    Number.isFinite(trigger.receivedAt);
  if (!ok) throw new CoreError("invalid_input", "receive: the Trigger is malformed");
}

export function toDisposition(state: DispositionState): Disposition {
  if (state.kind === "filtered") return { kind: "filtered", reason: "unaddressed" };
  if (state.kind === "ticket") return { kind: "ticket", ticketId: state.ticketId };
  return {
    kind: "main-session",
    candidates: [...state.candidates],
    started: [...state.started],
    delivered: [...(state.delivered ?? [])],
  };
}

// Exported for F3's release: a Ticket that gives a Trigger back without a reason (end, stop, a refused Resume) submits
// the same ordinary candidate card a fresh relay would, not a handback's reasoned one.
export function executorsCard(rt: Runtime): string | undefined {
  const available = rt.executors.available();
  return available.length < 2 ? undefined : executorsLine(available, rt.executors.defaultId);
}

export function relayText(trigger: Trigger, candidates: readonly Candidate[], canAttach: boolean, hasMessenger: boolean, executors: string | undefined, replyGuard: boolean): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  const [primary, ...others] = trigger.threadKeys;
  const lines = [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${primary}`,
    `addressed to Pivot: ${trigger.addressed ? "yes" : "no"}`,
    answerLine(primary, hasMessenger, replyGuard),
  ];
  if (others.length > 0) lines.push(`also in threads: ${others.join(", ")}`);
  if (executors !== undefined) lines.push(executors);
  lines.push(...candidateLines(candidates, { canAttach }));
  lines.push("", trigger.text);
  return lines.join("\n");
}

// The only routing rule fan-out has today (see fanoutOwnerOf), named for the notice Main reads about it.
const FANOUT_REASON = "its own thread subscribes exactly one open ticket";

// An operator typed straight into the Ticket's Executor: the same kind of hand-over fan-out makes, so Main reads the same
// notice about who holds the Trigger and what it may still do with it.
const OPERATOR_REASON = "the operator typed straight into its Executor";

// Fan-out may only take a Trigger whose own Threads (not a reference) subscribe exactly one open Ticket: with none or
// more than one, a Thread alone does not decide whose work the message is, so it stays Main's call, as today.
function fanoutOwnerOf(rt: Runtime, candidates: readonly Candidate[]): string | undefined {
  if (rt.options.routing?.fanout !== true) return undefined;
  const subscribed = candidates.filter((candidate) => candidate.stage === "open" && candidate.vias.some((via) => via !== "reference"));
  return subscribed.length === 1 ? subscribed[0]!.ticketId : undefined;
}

// How one hand-over is announced to Main: a fan-out hand-over keeps `pivot.trigger` (Main reads it as a person's message
// in a thread it never answered), an operator's input gets its own kind, which renders as a system line.
interface Notice {
  readonly requestIdPrefix: string;
  readonly entryKind: string;
  readonly reason: string;
}

const FANOUT_NOTICE: Notice = { requestIdPrefix: "fanout-notice", entryKind: "pivot.trigger", reason: FANOUT_REASON };
const OPERATOR_NOTICE: Notice = { requestIdPrefix: "operator-notice", entryKind: "pivot.operator-input", reason: OPERATOR_REASON };

// Outside the commit that recorded the hand-over, and outside the catch around `deliver`: the hand-over already landed, so a
// problem writing this notice must never read as the Ticket refusing it. A `type: "write"` entry settles without a run
// (F2b), so Main is told who holds the Trigger without ever costing it a turn, and the requestId dedupes a notice this
// same crash-replay path would otherwise send twice.
async function submitNotice(rt: Runtime, trigger: Trigger, key: string, ticketId: string, notice: Notice): Promise<void> {
  await rt.root.submit(
    {
      type: "write",
      requestId: `${notice.requestIdPrefix}:${key}`,
      entry: {
        kind: notice.entryKind,
        data: { triggerRef: triggerRefOf(trigger.source, trigger.triggerId), threadKey: trigger.threadKeys[0], text: trigger.text },
        model: [{ role: "user", content: handoverNoticeText(trigger, ticketId, notice.reason), timestamp: rt.now() }],
      },
    },
    CTX,
  );
}

// Refuses a `deliverTo` hand-over this Ticket cannot take, inside the commit that would otherwise record it: the pending key
// (`TicketThreadsDoc.pending`) names a Trigger only an open period can ever hand back, so a Stopped Ticket must not get one.
// Reads only, and throws before that commit's first write.
async function assertHandoverTarget(tx: Tx, ticketId: string): Promise<void> {
  const latest = (await periodsIn(tx, ticketId)).at(-1);
  if (!latest) throw new CoreError("unknown_ticket", `receive: no Ticket ${ticketId}`);
  const ended = endedOf(latest);
  if (ended === "stopped") throw new CoreError("ticket_stopped", `receive: Ticket ${ticketId} was stopped and never resumes`);
  const state = ended === undefined ? await tx.doc(TicketStateDoc, latest.id as TaskId) : undefined;
  if (state?.stopping === true) throw new CoreError("ticket_stopped", `receive: Ticket ${ticketId} was stopped and never resumes`);
}

// Takes the hand-over's key out of the index once the operator's route is finished with it: a refused one so Recovery's
// `completeFanoutHandovers` cannot retry a Trigger this Ticket will never take, a landed one because `deliver` already
// records the delivery on the Trigger and that scan is gated on `routing.fanout`, off in most Pivots, so nothing else
// would ever prune it. Fan-out's own keys stay: its scan reads them.
async function removePendingKey(rt: Runtime, ticketId: string, key: string): Promise<void> {
  await rt.harness.commit(async (tx) => {
    const pending = (await tx.doc(TicketThreadsDoc, ticketId, null)).pending;
    const position = pending.indexOf(key);
    if (position >= 0) pending.splice(position, 1);
  }, CTX);
}

// The Ticket fan-out picked refused the hand-over after the first commit (stopped, gone, or its Executor unavailable): a
// person's message must still reach somebody, so this writes the same main-session Disposition and relay the ordinary
// path would have, in a second commit.
async function fallbackToMain(
  rt: Runtime,
  trigger: Trigger,
  key: string,
  candidates: readonly Candidate[],
  canAttach: boolean,
  messenger: MessengerExtension | undefined,
): Promise<Disposition> {
  const candidateIds = candidates.map((candidate) => candidate.ticketId);
  return rt.harness.commit(async (tx) => {
    const doc = await tx.doc(TriggerDoc, key, null);
    doc.disposition = { kind: "main-session", candidates: candidateIds, started: [], delivered: [] };
    await rt.root.submit(tx, {
      type: "input",
      content: relayText(trigger, candidates, canAttach, messenger !== undefined, executorsCard(rt), rt.options.replyGuard === true),
      requestId: `relay:${key}`,
      whenBusy: "followUp",
      entry: {
        kind: "pivot.trigger",
        data: {
          triggerRef: triggerRefOf(trigger.source, trigger.triggerId),
          threadKey: trigger.threadKeys[0],
          text: trigger.text,
        },
      },
    });
    return { kind: "main-session", candidates: candidateIds, started: [], delivered: [] };
  }, CTX);
}

export function receive(rt: Runtime, trigger: Trigger, options: ReceiveOptions = {}): Promise<ReceiveResult> {
  validate(trigger);
  const deliverTo = options.deliverTo;
  return rt.telemetry.startSpan(
    { name: "pivot.receive", attributes: { extension: trigger.source.extension, instance: trigger.source.instance } },
    async (span) => {
      const key = triggerKeyOf(trigger.source, trigger.triggerId);
      await rt.failpoint("receive.before-commit");
      const messenger = rt.messenger(trigger.source.extension);
      const references = referencesOf(messenger, trigger);
      const canAttach = attachableOf(messenger, trigger.threadKeys[0]);
      // tx.doc creates a missing document, so only Threads that already exist are read inside the commit.
      const referenced: string[] = [];
      for (const referenceKey of references) {
        const known = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(referenceKey), CTX);
        if (known && known.subscriptions.length > 0) referenced.push(referenceKey);
      }
      // Set only on the fan-out branch below, and only read by the fallback if `deliver` then refuses: the candidates
      // the commit saw, for the relay text a fallback to the Main Session would have sent in the first place.
      let fanoutCandidates: Candidate[] | undefined;
      const result = await rt.harness.commit(async (tx): Promise<ReceiveResult> => {
        const doc = await tx.doc(TriggerDoc, key, null);
        if (doc.received) {
          const stored = doc.disposition ?? { kind: "filtered" as const };
          const recorded = deliverTo === undefined ? undefined : (doc.delivered ?? []).find((entry) => entry.ticketId === deliverTo)?.result;
          return { result: "duplicate", disposition: toDisposition(stored as DispositionState), ...(recorded === undefined ? {} : { delivery: recorded }) };
        }

        return rt.telemetry.startSpan({ name: "pivot.route", attributes: { addressed: trigger.addressed } }, async (route) => {
          // Read phase: every table read comes before the first write.
          const threads = [];
          for (const threadKey of trigger.threadKeys) threads.push(await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null));
          const referenceThreads = [];
          for (const referenceKey of referenced) referenceThreads.push(await tx.doc(ThreadDoc, threadDocKeyOf(referenceKey), null));

          if (deliverTo !== undefined) await assertHandoverTarget(tx, deliverTo);

          const primaryHasSubscriptions = (threads[0]?.subscriptions.length ?? 0) > 0;
          const filtered = deliverTo === undefined && !trigger.addressed && !primaryHasSubscriptions;
          let candidates: Candidate[] = [];
          if (deliverTo === undefined && !filtered) {
            const found: Found[] = [];
            for (const thread of threads) {
              for (const { ticketId, kind, at } of thread.subscriptions) {
                found.push({ ticketId, via: kind === "start" ? "start-thread" : "attached-thread", at });
              }
            }
            for (const thread of referenceThreads) {
              for (const { ticketId, at } of thread.subscriptions) found.push({ ticketId, via: "reference", at });
            }
            candidates = await candidatesIn(tx, found);
          }

          for (const [position, threadKey] of trigger.threadKeys.entries()) {
            const thread = threads[position]!;
            if (thread.threadKey === "") {
              thread.threadKey = threadKey;
              thread.extension = trigger.source.extension;
            }
            thread.lastTriggerId = trigger.triggerId;
            await upsertCursor(tx, trigger.source, threadKey, trigger.triggerId, rt.now());
          }

          doc.received = true;
          doc.source = { extension: trigger.source.extension, instance: trigger.source.instance };
          doc.triggerId = trigger.triggerId;
          doc.threadKeys = [...trigger.threadKeys];
          doc.author = { id: trigger.author.id, name: trigger.author.name ?? null };
          doc.text = trigger.text;
          doc.receivedAt = trigger.receivedAt;
          doc.addressed = trigger.addressed;
          doc.raw = JSON.parse(JSON.stringify(trigger.raw)) as JsonObject;
          doc.references = references;

          if (filtered) {
            doc.disposition = { kind: "filtered" };
            route.setAttributes({ disposition: "filtered" });
            return { result: "accepted", disposition: { kind: "filtered", reason: "unaddressed" } };
          }

          if (deliverTo !== undefined) {
            doc.disposition = { kind: "ticket", ticketId: deliverTo };
            // F4b, the same reason the fan-out branch pushes here: the index entry is named in the commit that records the
            // Disposition, before `deliver` (called after this commit returns) ever runs, so a crash in between leaves both
            // or neither, never a hand-over Recovery has no way to find.
            const pending = (await tx.doc(TicketThreadsDoc, deliverTo, null)).pending;
            if (!pending.includes(key)) pending.push(key);
            route.setAttributes({ disposition: "ticket", candidates: 0 });
            return { result: "accepted", disposition: { kind: "ticket", ticketId: deliverTo } };
          }

          const fanoutTicketId = fanoutOwnerOf(rt, candidates);
          if (fanoutTicketId !== undefined) {
            fanoutCandidates = candidates;
            doc.disposition = { kind: "ticket", ticketId: fanoutTicketId };
            // F4b: named in the same commit as the Disposition above, before `deliver` (called after this commit returns)
            // ever runs, so a crash in between leaves both or neither, never a Disposition with no way for Recovery to
            // find it (TicketThreadsDoc is a family, not scannable on its own; see completeFanoutHandovers).
            const pending = (await tx.doc(TicketThreadsDoc, fanoutTicketId, null)).pending;
            if (!pending.includes(key)) pending.push(key);
            route.setAttributes({ disposition: "ticket", candidates: candidates.length });
            return { result: "accepted", disposition: { kind: "ticket", ticketId: fanoutTicketId } };
          }

          const candidateIds = candidates.map((candidate) => candidate.ticketId);
          doc.disposition = { kind: "main-session", candidates: candidateIds, started: [], delivered: [] };
          route.setAttributes({ disposition: "main-session", candidates: candidates.length });
          await rt.root.submit(tx, {
            type: "input",
            content: relayText(trigger, candidates, canAttach, messenger !== undefined, executorsCard(rt), rt.options.replyGuard === true),
            requestId: `relay:${key}`,
            whenBusy: "followUp",
            entry: {
              kind: "pivot.trigger",
              data: {
                triggerRef: triggerRefOf(trigger.source, trigger.triggerId),
                threadKey: trigger.threadKeys[0],
                text: trigger.text,
              },
            },
          });
          return { result: "accepted", disposition: { kind: "main-session", candidates: candidateIds, started: [], delivered: [] } };
        });
      }, CTX);

      let finalResult = result;
      const handoverTicketId = result.disposition.kind === "ticket" ? result.disposition.ticketId : undefined;
      // `deliverTo` drives only the Ticket it named: a repeat whose recorded Disposition names another Ticket (fan-out's) is a
      // duplicate and leaves that Ticket's own hand-over alone.
      if (handoverTicketId !== undefined && (deliverTo === undefined || deliverTo === handoverTicketId)) {
        const notice = deliverTo === undefined ? FANOUT_NOTICE : OPERATOR_NOTICE;
        await rt.failpoint("receive.after-fanout-commit");
        let handedOver = false;
        try {
          // Also on a duplicate: the disposition is stored by one commit and the hand-over runs after it, so a crash in
          // between leaves a Trigger with a Ticket's disposition and no delivery. `deliver` records what it handed to
          // which Ticket, so this call completes a missing hand-over and leaves a completed one alone.
          const handed = await deliver(rt, { ticketId: handoverTicketId, source: trigger.source, triggerId: trigger.triggerId });
          handedOver = true;
          finalResult = { ...finalResult, delivery: handed.result };
        } catch (error) {
          if (!(error instanceof CoreError)) throw error;
          // F4c/F4d: `deliver` commits the ledger entry before it ever hands the text to the Executor, so a CoreError
          // here can land on either side of that commit. `deliverLanded` (deliver.ts) tells them apart; a landed
          // commit stays the Ticket's, for the open period's own ledger replay, same as completeFanoutHandovers's own
          // reconciliation of a crashed hand-over (recovery.ts).
          const landed = await deliverLanded(rt, key, handoverTicketId);
          if (landed !== undefined) {
            handedOver = true;
            finalResult = { ...finalResult, delivery: landed };
          } else if (deliverTo !== undefined) {
            // An operator's message has no second route: the Ticket stopped or vanished between the commit and here, so the
            // hand-over is refused and its pending key is taken back rather than left for Recovery to retry for ever.
            await removePendingKey(rt, handoverTicketId, key);
            throw error;
          } else if (result.result === "accepted") {
            // The Ticket fan-out picked would not take it after all: a person's message must not disappear, so it goes
            // through the ordinary path instead, exactly as if no live Ticket had matched.
            const disposition = await fallbackToMain(rt, trigger, key, fanoutCandidates ?? [], canAttach, messenger);
            finalResult = { result: "accepted", disposition };
          }
        }
        if (handedOver && deliverTo !== undefined) await removePendingKey(rt, handoverTicketId, key);
        if (handedOver) await submitNotice(rt, trigger, key, handoverTicketId, notice);
      }

      span.setAttributes({ result: finalResult.result, disposition: finalResult.disposition.kind });
      const source = { extension: trigger.source.extension, instance: trigger.source.instance };
      rt.emit({ kind: "trigger-received", source, triggerId: trigger.triggerId, addressed: trigger.addressed, duplicate: finalResult.result === "duplicate" });
      if (finalResult.result === "accepted") {
        const { disposition } = finalResult;
        rt.emit({
          kind: "disposition",
          source,
          triggerId: trigger.triggerId,
          outcome: disposition.kind === "filtered" ? "filtered" : disposition.kind === "ticket" ? "ticket" : "main-session",
          ticketIds: disposition.kind === "main-session" ? disposition.candidates : disposition.kind === "ticket" ? [disposition.ticketId] : [],
        });
        await rt.failpoint("receive.after-commit");
      }
      return finalResult;
    },
  );
}
