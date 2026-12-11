import type { JsonObject, TaskId, Tx } from "@earendil-works/pi-durable";
import type { Disposition, ReceiveOptions, ReceiveResult } from "./api.ts";
import type { ImageRef, Trigger } from "@pivot/extension-api";
import { attachmentDrafts, imageNotes, preparedAttachments, storeAttachments } from "./attachment.ts";
import { attachableOf, candidateLines, candidatesIn, referencesOf, type Candidate, type Found } from "./candidates.ts";
import { clearHeader as resetHeaderOf, resetEntry, triggerClearRequestId, triggerClearResult } from "./clear.ts";
import { CTX } from "./ctx.ts";
import { deliver, deliverLanded } from "./deliver.ts";
import { type DispositionState, type ReplyState, ThreadDoc, threadChannelOf, TicketStateDoc, TriggerDoc, type TriggerState } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { answerLine, clearedText, executorsLine, handoverNoticeText, replyLine } from "./messages.ts";
import { reply as sendReply } from "./reply.ts";
import type { Runtime } from "./runtime-context.ts";
import { upsertCursor } from "./source-cursors.ts";
import { endedOf, findTicketIn } from "./ticket-lookup.ts";

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

function validReply(reply: Trigger["replyTo"]): boolean {
  return (
    typeof reply === "object" &&
    reply !== null &&
    nonEmpty(reply.messageId) &&
    (reply.entryId === undefined || (Number.isSafeInteger(reply.entryId) && reply.entryId > 0)) &&
    (reply.author === undefined || nonEmpty(reply.author?.id)) &&
    (reply.text === undefined || typeof reply.text === "string") &&
    (reply.fromPivot === undefined || typeof reply.fromPivot === "boolean")
  );
}

// The images are checked whole by `preparedAttachments`; this much only says the field is a list of objects with the
// strings it is read for, so a malformed Trigger is refused as one instead of part-way through the loop that keys them.
function validImages(images: Trigger["images"]): boolean {
  return (
    images === undefined ||
    (Array.isArray(images) &&
      images.every(
        (image) =>
          typeof image === "object" &&
          image !== null &&
          typeof image.mimeType === "string" &&
          (!("data" in image) || image.data === undefined || typeof image.data === "string"),
      ))
  );
}

function validate(trigger: Trigger): void {
  const ok =
    typeof trigger === "object" &&
    trigger !== null &&
    nonEmpty(trigger.source?.entry) &&
    nonEmpty(trigger.triggerId) &&
    Array.isArray(trigger.threadKeys) &&
    trigger.threadKeys.length > 0 &&
    trigger.threadKeys.every(nonEmpty) &&
    nonEmpty(trigger.author?.id) &&
    typeof trigger.text === "string" &&
    typeof trigger.addressed === "boolean" &&
    Number.isFinite(trigger.receivedAt) &&
    validImages(trigger.images) &&
    (trigger.replyTo === undefined || validReply(trigger.replyTo));
  if (!ok) throw new CoreError("invalid_input", "receive: the Trigger is malformed");
}

function replyStateOf(reply: NonNullable<Trigger["replyTo"]>): ReplyState {
  return {
    messageId: reply.messageId,
    ...(reply.entryId === undefined ? {} : { entryId: reply.entryId }),
    author: reply.author === undefined ? null : { id: reply.author.id, name: reply.author.name ?? null },
    text: reply.text ?? null,
    fromPivot: reply.fromPivot === true,
  };
}

// The Trigger as its record keeps it; the Disposition and deliveries are written by the caller. `images` are the refs of
// the message's images, never the bytes: a routing document is read on every route, and one picture outweighs all of them.
function recordTrigger(doc: TriggerState, trigger: Trigger, references: string[], trace: Record<string, string> | undefined, images: readonly ImageRef[]): void {
  if (trace !== undefined) doc.trace = { ...trace };
  doc.received = true;
  doc.source = { entry: trigger.source.entry };
  doc.triggerId = trigger.triggerId;
  doc.threadKeys = [...trigger.threadKeys];
  doc.author = { id: trigger.author.id, name: trigger.author.name ?? null };
  doc.text = trigger.text;
  doc.receivedAt = trigger.receivedAt;
  doc.addressed = trigger.addressed;
  doc.raw = JSON.parse(JSON.stringify(trigger.raw)) as JsonObject;
  doc.references = references;
  if (images.length > 0) doc.images = images.map((image) => ({ ...image }));
  if (trigger.replyTo !== undefined) doc.replyTo = replyStateOf(trigger.replyTo);
}

export function toDisposition(state: DispositionState): Disposition {
  if (state.kind === "filtered") return { kind: "filtered", reason: "unaddressed" };
  if (state.kind === "ticket") return { kind: "ticket", ticketId: state.ticketId };
  if (state.kind === "cleared") return { kind: "cleared" };
  return {
    kind: "main-session",
    candidates: [...state.candidates],
    started: [...state.started],
    delivered: [...(state.delivered ?? [])],
  };
}

function executorsCard(rt: Runtime): string | undefined {
  const available = rt.executors.available();
  return available.length < 2 ? undefined : executorsLine(available, rt.executors.defaultId);
}

export function relayText(trigger: Trigger, candidates: readonly Candidate[], canAttach: boolean, hasChannel: boolean, executors: string | undefined, images: readonly ImageRef[] = []): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  const [primary, ...others] = trigger.threadKeys;
  const lines = [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${primary}`,
    `addressed to Pivot: ${trigger.addressed ? "yes" : "no"}`,
    answerLine(primary, hasChannel),
  ];
  const reply = replyLine(trigger);
  if (reply !== undefined) lines.push(reply);
  if (others.length > 0) lines.push(`also in threads: ${others.join(", ")}`);
  if (executors !== undefined) lines.push(executors);
  lines.push(...candidateLines(candidates, { canAttach }));
  lines.push("", trigger.text);
  // The images are part of what Main is told, not only what it is sent: a summary made after compaction keeps this line,
  // and the model reading a picture also has words to quote back.
  if (images.length > 0) lines.push("", ...imageNotes(images));
  return lines.join("\n");
}

// The user typed straight into a Ticket's Executor: Main reads one notice saying which Ticket holds the Trigger and that only a
// stop can still act on it. The wording was fan-out's, which said the same thing; fan-out itself is gone.
const HANDOVER_REASON = "the user typed straight into its Executor";

// Outside the commit that recorded the hand-over, and outside the catch around `deliver`: the hand-over already landed, so a
// problem writing this notice must never read as the Ticket refusing it. A `type: "write"` entry settles without a run
// (F2b), so Main is told who holds the Trigger without ever costing it a turn, and the requestId dedupes a notice a repeat
// of the same Trigger would otherwise send twice. Its own entry kind, because the person did not say this to Main.
async function submitNotice(rt: Runtime, trigger: Trigger, key: string, ticketId: string): Promise<void> {
  await rt.root.submit(
    {
      type: "write",
      requestId: `user-notice:${key}`,
      entry: {
        kind: "pivot.user-input",
        data: { triggerRef: triggerRefOf(trigger.source, trigger.triggerId), threadKey: trigger.threadKeys[0], text: trigger.text },
        model: [{ role: "user", content: handoverNoticeText(trigger, ticketId, HANDOVER_REASON), timestamp: rt.now() }],
      },
    },
    CTX,
  );
}

// Refuses a `deliverTo` hand-over this Ticket cannot take, inside the commit that would otherwise record it, before that
// commit's first write: a Stopped Ticket never resumes, so recording a Disposition that names it would point at nobody.
async function assertHandoverTarget(tx: Tx, ticketId: string): Promise<void> {
  const latest = await findTicketIn(tx, ticketId);
  if (!latest) throw new CoreError("unknown_ticket", `receive: no Ticket ${ticketId}`);
  const ended = endedOf(latest);
  if (ended === "stopped") throw new CoreError("ticket_stopped", `receive: Ticket ${ticketId} was stopped and never resumes`);
  const state = ended === undefined ? await tx.doc(TicketStateDoc, latest.id as TaskId) : undefined;
  if (state?.stopping === true) throw new CoreError("ticket_stopped", `receive: Ticket ${ticketId} was stopped and never resumes`);
}

// Marks a Trigger a Watchdog raised (watchdogs.ts), so a reader of Main's conversation can tell a notice from a person
// without guessing from the Source's name. A symbol key: no caller of the public `receive` can name it.
export const FROM_WATCHDOG: unique symbol = Symbol("pivot.fromWatchdog");
export type InternalReceiveOptions = ReceiveOptions & { readonly [FROM_WATCHDOG]?: true };

// The one word a person types to start Main's context over (clear.ts). Nobody else's Trigger is a command: a Watchdog's
// notice and a hand-over to a Ticket are messages whatever they say. A leading space keeps it a message, which is how a
// person sends the word itself; a platform's trailing whitespace is ignored.
const CLEAR_COMMAND = "/clear";

function clearsMain(trigger: Trigger, options: InternalReceiveOptions): boolean {
  return options.deliverTo === undefined && options[FROM_WATCHDOG] !== true && trigger.addressed && trigger.text.trimEnd() === CLEAR_COMMAND;
}

// What the Thread a person typed `/clear` in is told: the command never reached Main, so nothing else would answer it. A
// Thread with no messenger (the console's own Source) has no one to tell; its page says what it did instead.
async function confirmCleared(rt: Runtime, trigger: Trigger, key: string, result: "cleared" | "queued"): Promise<void> {
  const threadKey = trigger.threadKeys[0];
  if (threadKey === undefined) return;
  const thread = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(threadKey), CTX);
  if (thread === undefined || rt.channel(threadChannelOf(thread)) === undefined) return;
  try {
    await sendReply(rt, { threadKey, text: clearedText(result), idempotencyKey: `clear:${key}` });
  } catch (error) {
    // A confirmation nobody could send is no reason to fail the clear that already happened.
    if (!(error instanceof CoreError)) throw error;
  }
}

// Main's copy of a relayed Trigger. `from` and `answerBy` are for `usage`: a Watchdog notice is no person's message, and a
// Source with a messenger is answered by `reply`, one without by text in Main's conversation.
function relayData(trigger: Trigger, hasChannel: boolean, fromWatchdog: boolean, images: readonly ImageRef[]) {
  return {
    triggerRef: triggerRefOf(trigger.source, trigger.triggerId), receivedAt: trigger.receivedAt,
    from: fromWatchdog ? "watchdog" : "source",
    answerBy: hasChannel ? "reply" : "text",
    threadKey: trigger.threadKeys[0],
    replyOwed: trigger.addressed && hasChannel,
    text: trigger.text,
    ...(images.length === 0 ? {} : { images: images.map((image) => ({ ...image })) }),
  };
}

export function receive(rt: Runtime, trigger: Trigger, options: InternalReceiveOptions = {}): Promise<ReceiveResult> {
  validate(trigger);
  const deliverTo = options.deliverTo;
  // Before the commit and before anything is stored: an image the core cannot vouch for is refused whole, so no entry
  // ever holds one that would fail every later request. A repeat of a Trigger already received re-checks its images
  // here, so only a limit tightened between versions can turn a retry from `duplicate` into `invalid_input`.
  // A Ticket's Executor is handed text alone until PR 4 carries images across the handoff; accepting an image here
  // would store it and let it vanish without a word.
  if (deliverTo !== undefined && trigger.images !== undefined && trigger.images.length > 0) {
    throw new CoreError("invalid_input", "receive: an image cannot reach a Ticket's Executor yet, so deliverTo takes text alone");
  }
  const prepared = preparedAttachments(trigger.images);
  return rt.telemetry.startSpan(
    { name: "pivot.receive", attributes: { entry: trigger.source.entry, triggerId: trigger.triggerId } },
    async (span) => {
      const key = triggerKeyOf(trigger.source, trigger.triggerId);
      await rt.failpoint("receive.before-commit");
      const triggerApi = rt.trigger(trigger.source.entry);
      const channel = rt.channel(trigger.source.entry);
      const references = referencesOf(triggerApi, trigger);
      const canAttach = attachableOf(channel, trigger.threadKeys[0]);
      // tx.doc creates a missing document, so only Threads that already exist are read inside the commit.
      const referenced: string[] = [];
      for (const referenceKey of references) {
        const known = await rt.harness.snapshot(ThreadDoc, threadDocKeyOf(referenceKey), CTX);
        if (known && known.subscriptions.length > 0) referenced.push(referenceKey);
      }
      // A person's `/clear` becomes a reset instead of a relay, and its header is read before the commit that stores both.
      const resetHeader = clearsMain(trigger, options) ? await resetHeaderOf(rt) : undefined;
      const result = await rt.harness.commit(async (tx): Promise<ReceiveResult> => {
        const doc = await tx.doc(TriggerDoc, key, null);
        if (doc.received) {
          const stored = doc.disposition ?? { kind: "filtered" as const };
          const recorded = deliverTo === undefined ? undefined : (doc.delivered ?? []).find((entry) => entry.ticketId === deliverTo)?.result;
          return { result: "duplicate", disposition: toDisposition(stored as DispositionState), ...(recorded === undefined ? {} : { delivery: recorded }) };
        }

        return rt.telemetry.startSpan({ name: "pivot.route", attributes: { addressed: trigger.addressed, triggerId: trigger.triggerId } }, async (route) => {
          // Read phase: every table read comes before the first write.
          const threads = [];
          for (const threadKey of trigger.threadKeys) threads.push(await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null));
          const referenceThreads = [];
          for (const referenceKey of referenced) referenceThreads.push(await tx.doc(ThreadDoc, threadDocKeyOf(referenceKey), null));

          if (deliverTo !== undefined) await assertHandoverTarget(tx, deliverTo);

          const primaryHasSubscriptions = (threads[0]?.subscriptions.length ?? 0) > 0;
          const filtered = deliverTo === undefined && !trigger.addressed && !primaryHasSubscriptions;
          // Still the read phase: whether each image's bytes are already stored. A Trigger nobody will read stores no
          // images: a filtered one reaches no conversation, and a `/clear` discards the message it came on.
          const attachments = filtered || resetHeader !== undefined ? [] : await attachmentDrafts(tx, prepared);
          const images = attachments.map((attachment) => attachment.image);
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
              thread.entry = trigger.source.entry;
            }
            thread.lastTriggerId = trigger.triggerId; thread.lastTriggerEntry = trigger.source.entry;
            await upsertCursor(tx, trigger.source, threadKey, trigger.triggerId, rt.now());
          }

          recordTrigger(doc, trigger, references, span.propagation?.inject(span), images);
          storeAttachments(attachments, rt.now());

          if (filtered) {
            doc.disposition = { kind: "filtered" };
            route.setAttributes({ disposition: "filtered" });
            return { result: "accepted", disposition: { kind: "filtered", reason: "unaddressed" } };
          }

          if (resetHeader !== undefined) {
            // The reset is admitted in this commit, so the Trigger's record and the reset are stored together: a crash
            // before it leaves neither, and the Source's catch-up repeats the Trigger. The header was read before the
            // commit, because a Harness read inside one waits on the line the commit holds.
            doc.disposition = { kind: "cleared" };
            route.setAttributes({ disposition: "cleared" });
            await rt.root.admit(tx, { type: "write", requestId: triggerClearRequestId(key), entry: resetEntry(resetHeader, rt.now()) });
            return { result: "accepted", disposition: { kind: "cleared" } };
          }

          if (deliverTo !== undefined) {
            // `deliver` runs after this commit returns. A crash in between leaves this Disposition with no delivery; the
            // caller's retry with the same triggerId is a duplicate, and the duplicate path below runs `deliver` again.
            doc.disposition = { kind: "ticket", ticketId: deliverTo };
            route.setAttributes({ disposition: "ticket", candidates: 0 });
            return { result: "accepted", disposition: { kind: "ticket", ticketId: deliverTo } };
          }

          const candidateIds = candidates.map((candidate) => candidate.ticketId);
          doc.disposition = { kind: "main-session", candidates: candidateIds, started: [], delivered: [] };
          route.setAttributes({ disposition: "main-session", candidates: candidates.length });
          await rt.root.admit(tx, {
            type: "input",
            // The image itself goes into the entry, before the text that names it: Main reads the picture, and the bytes
            // are what Durable stores, so the context (and its prompt cache) never changes under a later request.
            content: prepared === undefined ? relayText(trigger, candidates, canAttach, channel !== undefined, executorsCard(rt)) : [
              ...prepared.images.map((image) => image.content),
              { type: "text", text: relayText(trigger, candidates, canAttach, channel !== undefined, executorsCard(rt), images) },
            ],
            requestId: `relay:${key}`,
            whenBusy: "followUp", onAbort: "keep",
            entry: {
              kind: "pivot.trigger",
              data: relayData(trigger, channel !== undefined, options[FROM_WATCHDOG] === true, images),
            },
          });
          return { result: "accepted", disposition: { kind: "main-session", candidates: candidateIds, started: [], delivered: [] } };
        });
      }, CTX);

      let finalResult = result;
      // The reset is already stored, in the commit above; what is left is the answer a person is owed in their Thread.
      // Crash story: a kill between that commit and this send loses the confirmation for good, because the commit also
      // moved the Source's cursor and catch-up will not repeat the Trigger. The reset the person asked for stands and the
      // transcript shows its divider, so what is missing is one line in the Thread - the same bounded loss the hand-over's
      // notice accepts (`submitNotice`). A repeat of the Trigger resends it, keyed `clear:<key>`, so nobody gets it twice.
      if (finalResult.disposition.kind === "cleared") {
        const cleared = await triggerClearResult(rt, key);
        if (cleared !== undefined) await confirmCleared(rt, trigger, key, cleared);
      }
      const handoverTicketId = result.disposition.kind === "ticket" ? result.disposition.ticketId : undefined;
      // Only the Ticket `deliverTo` named: a repeat whose recorded Disposition names another Ticket is a plain duplicate.
      if (handoverTicketId !== undefined && deliverTo === handoverTicketId) {
        await rt.failpoint("receive.after-handover-commit");
        try {
          // Also on a duplicate: the Disposition is stored by one commit and the hand-over runs after it, so a crash in
          // between leaves a Trigger with a Ticket's Disposition and no delivery. `deliver` records what it handed to
          // which Ticket, so this call completes a missing hand-over and leaves a completed one alone.
          const handed = await deliver(rt, {
            ticketId: handoverTicketId,
            source: trigger.source,
            triggerId: trigger.triggerId,
            ...(options.answers === undefined ? {} : { answers: options.answers }),
          });
          finalResult = { ...finalResult, delivery: handed.result };
        } catch (error) {
          if (!(error instanceof CoreError)) throw error;
          // F4c/F4d: `deliver` commits the ledger entry before it ever hands the text to the Executor, so a CoreError
          // here can land on either side of that commit. `deliverLanded` (deliver.ts) tells them apart.
          const landed = await deliverLanded(rt, key, handoverTicketId);
          if (landed === undefined) throw error;
          finalResult = { ...finalResult, delivery: landed };
        }
        await submitNotice(rt, trigger, key, handoverTicketId);
      }

      span.setAttributes({ result: finalResult.result, disposition: finalResult.disposition.kind });
      const source = { entry: trigger.source.entry };
      rt.emit({ kind: "trigger-received", source, triggerId: trigger.triggerId, addressed: trigger.addressed, duplicate: finalResult.result === "duplicate" });
      if (finalResult.result === "accepted") {
        const { disposition } = finalResult;
        rt.emit({
          kind: "disposition",
          source,
          triggerId: trigger.triggerId,
          outcome: disposition.kind === "filtered" ? "filtered" : disposition.kind === "ticket" ? "ticket" : disposition.kind === "cleared" ? "cleared" : "main-session",
          ticketIds: disposition.kind === "main-session" ? disposition.candidates : disposition.kind === "ticket" ? [disposition.ticketId] : [],
        });
        await rt.failpoint("receive.after-commit");
      }
      return finalResult;
    },
  );
}
