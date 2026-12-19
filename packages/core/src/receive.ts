import type { JsonObject, TaskId, Tx } from "@earendil-works/pi-durable";
import { withTelemetry } from "@earendil-works/chord/context";
import type { Disposition, ReceiveOptions, ReceiveResult } from "./api.ts";
import type { EntryId, ImageRef, Trigger } from "@pivot/extension-api";
import { openQuestions } from "./questions.ts";
import { attachmentDrafts, imageNotes, preparedAttachments, storeAttachments } from "./attachment.ts";
import { attachableOf, candidateLines, candidatesIn, referencesOf, type Candidate, type Found } from "./candidates.ts";
import { clearHeader as resetHeaderOf, resetEntry, triggerClearRequestId, triggerClearResult } from "./clear.ts";
import { CTX } from "./ctx.ts";
import { deliver, deliverLanded, planCardReply, type CardReplyPlan } from "./deliver.ts";
import { DecisionsDoc, InboxMarksDoc, MainQuestionsDoc, OutboxDoc, ReceiptDoc, type DispositionState, type ReplyState, ThreadDoc, threadChannelOf, TicketStateDoc, type TicketStateValue, TriggerDoc, type TriggerState } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { parseInterviewReply } from "./interview-surface.ts";
import { automaticWhenBusy, modeFor, whenBusyOf } from "./input-mode.ts";
import { replyMessageId, threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { answerLine, clearedText, executorsLine, handoverNoticeText, mainQuestionLines, replyLine } from "./messages.ts";
import { answerTextOf } from "@pivot/extension-api/surface";
import { pickOpenQuestions, closePickedQuestions } from "./main-questions.ts";
import { deliverReceipt } from "./outbox.ts";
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

function validCardReply(reply: Trigger["cardReply"]): boolean {
  return (
    reply === undefined ||
    (typeof reply === "object" &&
      reply !== null &&
      (reply.scope === "main" ? reply.ticketId === undefined : reply.scope === undefined && nonEmpty(reply.ticketId)) &&
      Number.isSafeInteger(reply.pv) &&
      reply.pv > 0)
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
    (trigger.mayStart === undefined || typeof trigger.mayStart === "boolean") &&
    validImages(trigger.images) &&
    (trigger.replyTo === undefined || validReply(trigger.replyTo)) &&
    validCardReply(trigger.cardReply);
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
  if (trigger.mayStart !== undefined) doc.mayStart = trigger.mayStart;
  const raw = JSON.parse(JSON.stringify(trigger.raw)) as JsonObject;
  // Kept in raw JSON (no new document field) so a retry after a crash between the routing commit and the delivery can
  // resolve the same numbered card again without adding a schema version.
  if (trigger.cardReply?.ticketId !== undefined) raw.pivotCardReply = { ticketId: trigger.cardReply.ticketId, pv: trigger.cardReply.pv };
  doc.raw = raw;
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

export function relayText(trigger: Trigger, candidates: readonly Candidate[], canAttach: boolean, hasChannel: boolean, executors: string | undefined, images: readonly ImageRef[] = [], questionLines: readonly string[] = []): string {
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
  lines.push(...questionLines);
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
async function submitNotice(rt: Runtime, trigger: Trigger, key: string, ticketId: string, reason: string): Promise<void> {
  await rt.root.submit(
    {
      type: "write",
      requestId: `user-notice:${key}`,
      entry: {
        kind: "pivot.user-input",
        data: { triggerRef: triggerRefOf(trigger.source, trigger.triggerId), threadKey: trigger.threadKeys[0], text: trigger.text },
        model: [{ role: "user", content: handoverNoticeText(trigger, ticketId, reason), timestamp: rt.now() }],
      },
    },
    CTX,
  );
}

// Refuses a `deliverTo` hand-over this Ticket cannot take, inside the commit that would otherwise record it, before that
// commit's first write: a Stopped Ticket never resumes, so recording a Disposition that names it would point at nobody.
// The open period's state comes back for the Limits below, and is undefined for an ended Ticket, which this hand-over
// resumes (a resumed period starts counting from zero).
async function assertHandoverTarget(tx: Tx, ticketId: string): Promise<TicketStateValue | undefined> {
  const latest = await findTicketIn(tx, ticketId);
  if (!latest) throw new CoreError("unknown_ticket", `receive: no Ticket ${ticketId}`);
  const ended = endedOf(latest);
  if (ended === "stopped") throw new CoreError("ticket_stopped", `receive: Ticket ${ticketId} was stopped and never resumes`);
  const state = ended === undefined ? await tx.doc(TicketStateDoc, latest.id as TaskId) : undefined;
  if (state?.stopping === true) throw new CoreError("ticket_stopped", `receive: Ticket ${ticketId} was stopped and never resumes`);
  return state;
}

// C2's two limits, decided in the commit that records the Trigger so a refusal stores nothing at all. Both are a Source's:
// a person's own message into a Ticket (the console's answer route, an `answers` delivery) is never counted or refused,
// because a person always wins over an automatic follow-up.
function countSourceDelivery(state: TicketStateValue, options: InternalReceiveOptions, ticketId: string): void {
  const sourceDelivery = options.sourceDelivery;
  if (sourceDelivery === undefined) return;
  if (options.refuseWhenWaiting === true && state.result === null && openQuestions(state).length > 0) {
    throw new CoreError("attention", `receive: Ticket ${ticketId} waits on a person's answer, so an automatic follow-up is refused`);
  }
  const used = state.sourceDeliveries?.[sourceDelivery.entry] ?? 0;
  if (used >= sourceDelivery.max) {
    throw new CoreError("too_many", `receive: this entry already handed Ticket ${ticketId} ${used} Triggers in this period; the limit is ${sourceDelivery.max}`);
  }
  state.sourceDeliveries = { ...(state.sourceDeliveries ?? {}), [sourceDelivery.entry]: used + 1 };
}

// Marks a Trigger a Watchdog raised (watchdogs.ts), so a reader of Main's conversation can tell a notice from a person
// without guessing from the Source's name. A symbol key: no caller of the public `receive` can name it.
export const FROM_WATCHDOG: unique symbol = Symbol("pivot.fromWatchdog");
export type InternalReceiveOptions = ReceiveOptions & {
  readonly [FROM_WATCHDOG]?: true;
  // C2: the entry an automatic hand-over is counted against, and the cap of one Ticket period's hand-overs from it.
  readonly sourceDelivery?: { readonly entry: EntryId; readonly max: number };
  // C2: refuse the hand-over when the Ticket waits on a person's answer (the source contract's `attention`).
  readonly refuseWhenWaiting?: boolean;
  // What Main's one line says this hand-over was: a person typing into the Executor unless a Source says otherwise.
  readonly noticeReason?: string;
};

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
  if (options.mainQuestionId !== undefined && (deliverTo !== undefined || options.reply || trigger.cardReply || !trigger.text.trim())) {
    throw new CoreError("invalid_input", "receive: a Main answer needs one target and non-empty text");
  }
  // One mode for this message, resolved once: `other` is the opposite of the setting as it stands now, and the same mode
  // rides with a hand-over to a Ticket, so a person's one press means one thing on both surfaces. A Watchdog's notice is
  // no person's message, so `input.mode` says nothing about it: a setting about the person's own typing never changes
  // what an automatic notice does to a run that is going. Like every other automatic input it waits for that run's end
  // until the run has outlasted the wait budget, and then joins it at the next boundary (#701, `automaticWhenBusy`).
  const inputMode = options[FROM_WATCHDOG] === true ? "queue" : modeFor(options.inputMode, rt.options.inputMode);
  // #695: what chose this message's mode and what it resolved to, recorded on the message's own span, so a message that
  // arrived as the wrong mode shows which step picked it before any record of placement is read.
  const input = {
    choice: options.inputMode ?? "default",
    setting: rt.options.inputMode ?? "queue",
    mode: inputMode,
    whenBusy: whenBusyOf(inputMode),
    from: options[FROM_WATCHDOG] === true ? "watchdog" : "person",
  } as const;
  // Before the commit and before anything is stored: an image the core cannot vouch for is refused whole, so no entry
  // ever holds one that would fail every later request. A repeat of a Trigger already received re-checks its images
  // here, so only a limit tightened between versions can turn a retry from `duplicate` into `invalid_input`.
  const prepared = preparedAttachments(trigger.images);
  return rt.telemetry.startSpan(
    {
      name: "pivot.receive",
      attributes: {
        entry: trigger.source.entry,
        triggerId: trigger.triggerId,
        "input.choice": input.choice,
        "input.setting": input.setting,
        "input.mode": input.mode,
        "input.whenBusy": input.whenBusy,
        "input.from": input.from,
        ...rt.observations.content({}, trigger.text),
      },
    },
    async (span) => {
      const key = triggerKeyOf(trigger.source, trigger.triggerId);
      // The main relay's admission carries this requestId (relay:<triggerKey>): the record of its submission takes the
      // mode and the message from here, since Durable's own submission record keeps neither. A Watchdog's notice records
      // the mode the commit decided (`automaticWhenBusy`, #701), so its record is written inside the commit.
      const recordAdmission = (whenBusy: "steer" | "followUp"): void =>
        rt.observations.admitted(`relay:${key}`, { whenBusy, trigger: triggerRefOf(trigger.source, trigger.triggerId) });
      if (options[FROM_WATCHDOG] !== true) recordAdmission(input.whenBusy);
      // The submission Main's relay was admitted as, when this message went to Main (#695): where it was placed.
      let mainSubmission: number | undefined;
      // A verified owner's numbered card reply: resolved before the routing commit's writes, and consumed after it.
      let cardPlan: CardReplyPlan | undefined;
      let staleNoticeId: string | undefined;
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
      const resetHeader = options.mainQuestionId === undefined && clearsMain(trigger, options) ? await resetHeaderOf(rt) : undefined;
      // The commit carries this message's span, so the admission Durable records inside it (`pi.durable.submit`) links
      // back to the receive record: trigger → submission (#695).
      const result = await rt.harness.commit(async (tx): Promise<ReceiveResult> => {
        // #701: a Watchdog's notice is an automatic input: it joins a run that is going at its next boundary once that
        // run has outlasted the wait budget, and waits for its end before that. Decided with the commit's other reads.
        const whenBusy = options[FROM_WATCHDOG] === true ? await automaticWhenBusy(tx, rt.root.id, rt.now()) : input.whenBusy;
        if (options[FROM_WATCHDOG] === true) {
          recordAdmission(whenBusy);
          span.setAttributes({ "input.whenBusy": whenBusy });
        }
        const doc = await tx.doc(TriggerDoc, key, null);
        if (doc.received) {
          const stored = doc.disposition ?? { kind: "filtered" as const };
          const targetTicket = deliverTo ?? (stored.kind === "ticket" ? stored.ticketId : undefined);
          const recordedEntry = targetTicket === undefined ? undefined : (doc.delivered ?? []).find((entry) => entry.ticketId === targetTicket);
          if (deliverTo === undefined && stored.kind === "ticket" && recordedEntry === undefined) {
            const raw = doc.raw?.pivotCardReply;
            if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
              const { ticketId: rawTicketId, pv: rawPv } = raw as Record<string, unknown>;
              if (typeof rawTicketId === "string" && rawTicketId !== "" && typeof rawPv === "number" && Number.isSafeInteger(rawPv) && rawPv > 0) {
                cardPlan = await planCardReply(tx, { ...trigger, text: doc.text, cardReply: { ticketId: rawTicketId, pv: rawPv } });
              }
            }
          }
          return {
            result: "duplicate",
            disposition: toDisposition(stored as DispositionState),
            ...(recordedEntry === undefined ? {} : { delivery: recordedEntry.result }),
          };
        }

        return rt.telemetry.startSpan({ name: "pivot.route", attributes: { addressed: trigger.addressed, triggerId: trigger.triggerId } }, async (route) => {
          // Read phase: every table read comes before the first write.
          const threads = [];
          for (const threadKey of trigger.threadKeys) threads.push(await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null));
          const referenceThreads = [];
          for (const referenceKey of referenced) referenceThreads.push(await tx.doc(ThreadDoc, threadDocKeyOf(referenceKey), null));

          if (deliverTo !== undefined) {
            const open = await assertHandoverTarget(tx, deliverTo);
            if (open !== undefined) countSourceDelivery(open, options, deliverTo);
          }

          const primaryHasSubscriptions = (threads[0]?.subscriptions.length ?? 0) > 0;
          // A verified Main card can be answered in a thread with no subscribed Ticket or bot mention.
          const unaddressed = !trigger.addressed && !primaryHasSubscriptions;
          const scheduled = trigger.author.id === "schedule" || typeof trigger.raw.scheduleId === "string";
          const candidate = deliverTo === undefined && resetHeader === undefined && options[FROM_WATCHDOG] !== true && trigger.cardReply !== undefined;
          if (candidate && (!unaddressed || trigger.cardReply?.scope === "main")) cardPlan = await planCardReply(tx, trigger);
          const filtered = deliverTo === undefined && unaddressed && cardPlan?.kind !== "main";
          // Read the question and decision records before admitting the message.
          const mainQuestions = deliverTo === undefined && !filtered && resetHeader === undefined && options[FROM_WATCHDOG] !== true ? await tx.doc(MainQuestionsDoc) : undefined;
          // Read with the other routing documents, before this commit writes anything: closing a question also moves its
          // linked pending decision to answered/withdrawn (#693).
          const decisions = mainQuestions !== undefined && mainQuestions.open.length > 0 ? await tx.doc(DecisionsDoc) : undefined;
          // Still the read phase: whether each image's bytes are already stored. A Trigger nobody will read stores no
          // images: a filtered one reaches no conversation, and a `/clear` discards the message it came on.
          const attachments = filtered || resetHeader !== undefined ? [] : await attachmentDrafts(tx, prepared);
          const images = attachments.map((attachment) => attachment.image);
          let candidates: Candidate[] = [];
          if (deliverTo === undefined && !filtered && resetHeader === undefined) {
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
          let queueStale: (() => void) | undefined;
          if (cardPlan?.kind === "stale") {
            const stalePlan = cardPlan;
            const messageId = replyMessageId(`card-stale:${key}`);
            staleNoticeId = messageId;
            const receipt = await tx.doc(ReceiptDoc, messageId, null);
            const outbox = await tx.doc(OutboxDoc);
            queueStale = () => {
              if (receipt.threadKey !== "") return;
              const now = rt.now();
              receipt.threadKey = trigger.threadKeys[0]!;
              receipt.text = stalePlan.notice;
              receipt.key = `card-stale:${key}`;
              receipt.status = "pending";
              receipt.attempts = 0;
              receipt.createdAt = now;
              receipt.updatedAt = now;
              if (!outbox.pending.includes(messageId)) outbox.pending.push(messageId);
            };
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
          if (options[FROM_WATCHDOG] === true) doc.automatic = true;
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

          if (cardPlan?.kind === "stale") {
            // The card in chat is not the card open now: close nothing, tell the person the current open numbers once,
            // and keep the notice in the outbox in this commit so a crash retries it like any other send.
            doc.disposition = { kind: "filtered" };
            queueStale?.();
            route.setAttributes({ disposition: "filtered" });
            return { result: "accepted", disposition: { kind: "filtered", reason: "unaddressed" } };
          }

          if (cardPlan?.kind === "answer") {
            // Reuse the direct answer path: the delivery after this commit closes the question it names in the same
            // transaction as the Executor hand-over. No Main turn is admitted.
            doc.disposition = { kind: "ticket", ticketId: cardPlan.ticketId };
            route.setAttributes({ disposition: "ticket", candidates: 0 });
            return { result: "accepted", disposition: { kind: "ticket", ticketId: cardPlan.ticketId }, inputMode };
          }

          if (deliverTo !== undefined) {
            // `deliver` runs after this commit returns. A crash in between leaves this Disposition with no delivery; the
            // caller's retry with the same triggerId is a duplicate, and the duplicate path below runs `deliver` again.
            doc.disposition = { kind: "ticket", ticketId: deliverTo };
            route.setAttributes({ disposition: "ticket", candidates: 0 });
            return { result: "accepted", disposition: { kind: "ticket", ticketId: deliverTo }, inputMode };
          }

          const disposition: DispositionState = { kind: "main-session", candidates: candidates.map((candidate) => candidate.ticketId), started: [], delivered: [] };
          doc.disposition = disposition;
          route.setAttributes({ disposition: "main-session", candidates: candidates.length });
          // Older cards sent a leading "m1: answer". Never scan prose or a card comment for other ids.
          const legacy = trigger.cardReply || options.reply ? undefined : /^(m\d+):\s*\S/.exec(trigger.text)?.[1];
          const target = options.mainQuestionId ?? legacy;
          const ids = scheduled ? [] : cardPlan?.kind === "main" ? cardPlan.questionIds : target ? [target] : [];
          const picked = mainQuestions === undefined ? [] : pickOpenQuestions(mainQuestions, ids).picked;
          if (options.mainQuestionId !== undefined && !picked.length) throw new CoreError("invalid_input", `receive: Main has no open question ${options.mainQuestionId}`);
          const mainOption = options.mainOptionKey === undefined ? undefined : picked[0]?.options?.find(option => option.key === options.mainOptionKey);
          if (options.mainOptionKey !== undefined) {
            const label = answerTextOf(mainOption?.label);
            if (!options.mainQuestionId || !mainOption || (trigger.text !== label && !trigger.text.startsWith(`${label} / 추가 의견: `))) {
              throw new CoreError("invalid_input", "receive: Main selection does not match the question option");
            }
          }
          const message = cardPlan?.kind === "main" ? { ...trigger, text: cardPlan.answerText } : trigger;
          const closedIds = new Set(picked.map((item) => item.id));
          const ambiguous = mainQuestions !== undefined && picked.length === 0 && mainQuestions.open.length > 1;
          const questionLines = mainQuestions === undefined ? [] : mainQuestionLines({
            answered: picked.map((item) => ({ id: item.id, text: item.text })),
            open: mainQuestions.open.filter((item) => !closedIds.has(item.id)),
            ambiguous,
          });
          if (mainQuestions !== undefined) {
            // Preserve the ledger guard even with only one open question. A bare number proves no binding.
            const unbound = !picked.length && (legacy !== undefined || trigger.cardReply !== undefined || parseInterviewReply(trigger.text) !== undefined);
            doc.mainQuestions = { answered: [...closedIds], open: mainQuestions.open.map(item => item.id), ambiguous: ambiguous || unbound };
          }
          // The id this message was admitted as, kept on the Trigger so a person can take it back while it is still queued.
          const submissionId = Number(await rt.root.admit(tx, {
            type: "input",
            // The image itself goes into the entry, before the text that names it: Main reads the picture, and the bytes
            // are what Durable stores, so the context (and its prompt cache) never changes under a later request.
            content: prepared === undefined ? relayText(message, candidates, canAttach, channel !== undefined, executorsCard(rt), [], questionLines) : [
              ...prepared.images.map((image) => image.content),
              { type: "text", text: relayText(message, candidates, canAttach, channel !== undefined, executorsCard(rt), images, questionLines) },
            ],
            requestId: `relay:${key}`,
            // The person's own message: this message's mode, or the setting's, decides whether it joins a Main run going;
            // a Watchdog's notice takes the mode `automaticWhenBusy` decided (#701).
            whenBusy, onAbort: "keep",
            entry: {
              kind: "pivot.trigger",
              data: relayData(message, channel !== undefined, options[FROM_WATCHDOG] === true, images),
            },
          }));
          doc.mainSubmissionId = submissionId;
          mainSubmission = submissionId;
          if (mainQuestions !== undefined && picked.length > 0) {
            const immediate = picked.filter(question => {
              const decision = decisions?.decisions.find(item => item.questionId === question.id && item.state === "pending" && item.grant);
              if (!decision || !decisions) return true;
              const optionKey = cardPlan?.kind === "main" ? cardPlan.selections.get(question.id) : mainOption?.key;
              decisions.replies ??= [];
              decisions.replies.push({ decisionId: decision.id, triggerKey: key, triggerRef: triggerRefOf(trigger.source, trigger.triggerId), ...(optionKey && { optionKey }) });
              return false;
            });
            await closePickedQuestions(tx, rt, mainQuestions, immediate, "answer", rt.now(), {
              ...(decisions === undefined ? {} : { decisions }),
              triggerRef: triggerRefOf(trigger.source, trigger.triggerId),
            });
          }
          if (options.reply) {
            const inbox = await tx.doc(InboxMarksDoc);
            inbox.replies = [...(inbox.replies ?? []), { requestId: `relay:${key}`, ...options.reply }];
          }
          return { result: "accepted", disposition: toDisposition(disposition), inputMode };
        });
      }, withTelemetry(span, CTX));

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
      if (staleNoticeId !== undefined) {
        try {
          await deliverReceipt(rt, staleNoticeId);
        } catch (error) {
          rt.reportExtension(error);
        }
      }
      const handoverTicketId = result.disposition.kind === "ticket" ? result.disposition.ticketId : undefined;
      const cardAnswer = cardPlan?.kind === "answer" ? cardPlan : undefined;
      // Only the Ticket `deliverTo` named, or the Ticket a numbered card reply resolved: a repeat whose recorded
      // Disposition names another Ticket is a plain duplicate.
      if (handoverTicketId !== undefined && (deliverTo === handoverTicketId || cardAnswer !== undefined)) {
        await rt.failpoint("receive.after-handover-commit");
        try {
          // Also on a duplicate: the Disposition is stored by one commit and the hand-over runs after it, so a crash in
          // between leaves a Trigger with a Ticket's Disposition and no delivery. `deliver` records what it handed to
          // which Ticket, so this call completes a missing hand-over and leaves a completed one alone.
          const handed = await deliver(rt, {
            ticketId: handoverTicketId,
            source: trigger.source,
            triggerId: trigger.triggerId,
            ...(cardAnswer !== undefined
              ? { answers: cardAnswer.questionIds, answerText: cardAnswer.answerText, cardPv: cardAnswer.pv }
              : options.answers === undefined ? {} : { answers: options.answers, ...(options.answerReportSeq === undefined ? {} : { cardPv: options.answerReportSeq }) }),
            inputMode,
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
        try {
          await submitNotice(rt, trigger, key, handoverTicketId, options.noticeReason ?? (cardAnswer === undefined ? HANDOVER_REASON : "a numbered answer in its thread"));
        } catch (error) {
          // The hand-over already landed: a notice Main could not take must not be reported to the Source as a refusal,
          // which would say nothing was delivered when something was.
          if (!(error instanceof CoreError)) rt.reportExtension(error);
        }
      }

      const destination = finalResult.disposition.kind === "main-session" ? "main" : finalResult.disposition.kind === "ticket" ? finalResult.disposition.ticketId : finalResult.disposition.kind;
      span.setAttributes({
        result: finalResult.result,
        disposition: finalResult.disposition.kind,
        destination,
        ...(mainSubmission === undefined ? {} : { submission: mainSubmission }),
      });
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
