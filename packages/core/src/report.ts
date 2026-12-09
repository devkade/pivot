import type { JsonObject, TaskId } from "@earendil-works/pi-durable";
import type { Report, ReportState } from "@pivot/extension-api";
import type { ReportResult, TicketStage } from "./api.ts";
import { applyReport, checkReportFields, endingOf, type ReportEffect, sameReport, statusOf } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc, TicketStateDoc, TicketThreadsDoc, type EndingState, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { answerHow, NOTE_MARK, titleOf } from "./messages.ts";
import { checkInterviewInput, lowerInterviewSurface } from "./interview-surface.ts";
import { checkReportPicture } from "./report-picture.ts";
import { checkReportParts, surfaceJson, tryLowerReportSurface } from "./report-surface.ts";
import { recordProgress } from "./progress-latch.ts";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";
import { displayIdOf, slugOfTicket } from "./slug.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, findTicketIn, inputOf, isEnded, stageOf } from "./ticket-lookup.ts";
import { reportSeqOf, setReportSeq } from "./period.ts";
import { processJudgements } from "./plan-judge.ts";

const STATES: ReadonlySet<string> = new Set<ReportState>(["progress", "idle", "ready", "blocked", "failed", "dropped"]);

type Committed = {
  readonly kind: "accepted" | "ignored";
  readonly stage: TicketStage;
  // The period task an ending Report decides: its settle phase is woken with `TicketSettled` under this task's key.
  readonly settle?: number;
  // A non-ending Report changed open items or their blocking flags.
  readonly attention?: boolean;
};

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// An ended period reads `open` when it failed: the Ticket stays retryable.
const endedStage = (state: EndingState): TicketStage => (state === "ready" ? "completed" : state === "dropped" ? "dropped" : "open");

// A Report the core's own progress tool sends: `heartbeat` marks the heartbeat form so the self-check's "did this run
// report?" stays false (S10), and `note` marks the news form of the same tool (S11): also not an outcome, and its relay line
// says what it is. No extension can set either: the extension API's Report has no such field, and Core.report takes a
// Report.
type ReportInput = Report & { readonly heartbeat?: boolean; readonly note?: boolean };

export async function report(rt: Runtime, input: ReportInput): Promise<ReportResult> {
  if (
    typeof input?.ticketId !== "string" ||
    input.ticketId === "" ||
    !STATES.has(input.state) ||
    typeof input.text !== "string" ||
    (input.evidence !== undefined && typeof input.evidence !== "string")
  ) {
    throw new CoreError("invalid_input", "report: ticketId, a known state and text are required");
  }
  checkReportFields(input);
  const evidence = input.evidence ?? null;
  const normalized = input.picture === undefined ? undefined : checkReportPicture(input.picture);
  const parts = input.parts === undefined ? undefined : checkReportParts(input.parts, normalized);
  // Trimmed text and a resolved choice/text kind: the attention reducer and the surface both read this value, never the
  // model's raw input.
  const interview = input.interview === undefined ? undefined : checkInterviewInput(input.interview);
  const checked = interview === undefined ? input : { ...input, interview };
  // The validated picture is JSON by construction; only its `readonly` arrays keep it out of the document's JsonObject.
  const picture = normalized === undefined ? undefined : (normalized as unknown as JsonObject);
  const ending = endingOf(input.state);

  await rt.failpoint("report.before-commit");
  const committed = await rt.harness.commit(async (tx): Promise<Committed> => {
    const record = await findTicketIn(tx, input.ticketId);
    if (!record) throw new CoreError("unknown_ticket", `report: no Ticket ${input.ticketId}`);
    if (isEnded(record)) return { kind: "ignored", stage: stageOf(record, null) };
    // The Ticket's own record, read before this commit's first write: the judgement request lands on it.
    const recordDoc = await tx.doc(TicketRecordDoc, input.ticketId, null);

    const checkpoint = checkpointOf(record);
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    // A stop was decided: nothing new reaches the Main Session, and no RESULT is ever posted for this period.
    if (state.stopping === true) return { kind: "ignored", stage: "stopped" };
    // The start phase has not committed, so the period has no settle sleep yet and no Assignment of its own: this Report is
    // a late one from an earlier Assignment. Recording a result now would leave the settle phase it sleeps into next
    // waiting for a signal nobody sends.
    if (checkpoint?.phase !== "settle") return { kind: "ignored", stage: "open" };
    const settle = record.id as number;
    const recorded = state.result;
    if (recorded !== null) return { kind: "ignored", stage: endedStage(recorded.state ?? "ready"), settle };
    const latest = state.latestReport;
    if (sameReport(latest, checked)) return { kind: "ignored", stage: "open" };

    const now = rt.now();
    // The Ticket's one counter (TicketRecordDoc) is what keeps a relay key unique across generations; nothing mirrors it.
    const seq = (await reportSeqOf(tx, input.ticketId)) + 1;
    // The Report's surface is built here, where the sequence number and the acceptance time exist. It is data only:
    // the Executor wrote the parts, the core owns the layout and the Ticket facts. Text and evidence are not capped by
    // the Report contract, so a legacy Report whose surface cannot fit them is stored without one and draws as text.
    // Explicit parts are the new write contract: if they cannot be stored as a surface, the call is refused before the
    // Ticket state changes so the Executor can shorten the content in the same call (design #4.5).
    const lowered = tryLowerReportSurface({ ticketId: input.ticketId, seq, state: input.state, text: input.text, evidence, parts, picture: normalized, at: now });
    if (lowered === undefined && parts !== undefined) {
      throw new CoreError("invalid_input", "report: parts do not fit a stored surface (64 KiB and 2,000 nodes); shorten the summary, evidence or picture");
    }
    const surface = lowered === undefined ? undefined : surfaceJson(lowered);
    const effect = applyReport(state, checked, seq, now);
    await setReportSeq(tx, input.ticketId, seq);
    // The interview's own surface binds to the questions the reducer opened in this same commit. A question already open
    // keeps its id, so the Interview the page draws and the Inbox row name the same item.
    const interviewSurface =
      interview === undefined
        ? undefined
        : surfaceJson(
            lowerInterviewSurface({
              ticketId: input.ticketId,
              seq,
              state: input.state,
              at: now,
              interview,
              questions: interview.questions.map((question) => {
                const item = state.attention?.open.find((open) => open.text === question.text);
                if (item === undefined) throw new CoreError("invalid_input", "report: interview question did not open");
                return { id: item.id, blocking: item.blocking };
              }),
            }),
          );
    // P7's progress signal, moved by the accepted commit that records the Report, never by a skipped or ignored one.
    if (input.state === "progress") state.lastProgressAt = recordProgress(state, now);
    state.latestReport = {
      state: input.state,
      text: input.text,
      evidence,
      receivedAt: now,
      seq,
      question: input.question?.trim() ?? null,
      blocking: input.blocking === true,
      withdraw: [...(input.withdraw ?? [])],
      ...(parts === undefined ? {} : { parts: parts as unknown as JsonObject }),
      ...(surface === undefined ? {} : { surface }),
      ...(interview === undefined ? {} : { interview: interview as unknown as JsonObject }),
      ...(interviewSurface === undefined ? {} : { interviewSurface }),
      ...(picture === undefined ? {} : { picture }),
      ...(input.heartbeat === true ? { heartbeat: true } : {}),
      ...(input.note === true ? { note: true } : {}),
    };
    if (ending !== undefined) state.result = { state: ending, text: input.text, evidence, at: now, seq };
    // A ready Report durably asks for the card judgement of the revision this Assignment started with: a restart finds
    // the request, and nothing here waits on the checks.
    if (input.state === "ready" && state.planAtStart !== undefined) {
      const card = state.planAtStart;
      recordDoc.planJudgements = {
        ...recordDoc.planJudgements,
        [String(recordDoc.generations)]: {
          assignment: recordDoc.generations,
          rev: card.rev,
          taskId: recordDoc.latestTaskId,
          at: now,
          status: "requested",
          criteria: card.criteria.map((criterion) => ({ ...criterion })),
          ...(recordDoc.workingDir === undefined ? {} : { workingDir: recordDoc.workingDir }),
        },
      };
    }

    const startThread = inputOf(record).startThread;
    const threads = (await tx.doc(TicketThreadsDoc, input.ticketId, null)).threads;
    const attached = threads.filter((thread) => thread.kind === "attached").map((thread) => thread.threadKey);
    const latestMessage = latestMessageOf(input.state, state.deliveries?.at(-1)?.threadKey ?? inputOf(record).resume?.threadKey);
    const replyThreads = [startThread, ...attached, ...(latestMessage === undefined ? [] : [latestMessage])];
    const threadsLine = [
      `threads: start ${startThread}`,
      ...(attached.length > 0 ? [`attached ${attached.join(", ")}`] : []),
      ...(latestMessage === undefined ? [] : [`latest message from ${latestMessage}`]),
    ].join("; ");
    const questionLines =
      ending === undefined
        ? [
            ...[...effect.openedQuestions, ...(state.attention?.open ?? []).filter((item) => effect.escalated.includes(item.id))].map(
              (item) => `question ${item.id} (${item.blocking ? "blocking" : "non-blocking"}): ${oneLine(item.text)}`,
            ),
            ...effect.withdrawn.map((item) => `question ${item.id} withdrawn: ${oneLine(item.text)}`),
          ]
        : [];
    await rt.root.admit(tx, {
      type: "input",
      content: [
        `[report ticket ${displayIdOf(input.ticketId, slugOfTicket(inputOf(record)))}] state: ${input.state}${input.note === true ? NOTE_MARK : ""}; ${answerHow(startThread, rt.channel(inputOf(record).source.entry) !== undefined)}`,
        input.text,
        ...(evidence === null ? [] : [`evidence: ${evidence}`]),
        ...questionLines,
        `status: ${statusOf(undefined, state)}`,
        `title: ${titleOf(inputOf(record).brief)}`,
        threadsLine,
      ].join("\n"),
      requestId: `report:${input.ticketId}:${seq}`,
      whenBusy: "followUp", onAbort: "keep",
      entry: {
        kind: "pivot.report",
        data: reportEntryData(input, { evidence, picture, surface, interviewSurface, seq, startThread, replyThreads, at: now }, effect, state),
      },
    });
    return {
      kind: "accepted",
      stage: ending === undefined ? "open" : endedStage(ending),
      settle: ending === undefined ? undefined : settle,
      attention: ending === undefined && effect.changed,
    };
  }, CTX);

  if (committed.kind === "accepted" && committed.settle !== undefined) await rt.failpoint("report.after-commit");
  else if (committed.kind === "accepted" && committed.attention === true) await rt.failpoint("report.after-attention-commit");
  // The commit recorded the result; the period's settle phase waits on this key. Delivered after the commit, so a Report
  // that recorded nothing sends nothing. A Report the commit ignored because the result was already recorded still sends
  // it: the key holds one value, so a second delivery is a duplicate the period wakes on once.
  if (committed.settle !== undefined) await rt.harness.signal(committed.settle as TaskId, TicketSettled, settleKeyOf(committed.settle), {}, CTX);
  // A ready Report is the moment the card's machine-checkable criteria are judged. The judgement runs beside the Report,
  // not in it: a command can take minutes, and the Assignment's settle must not wait on a check. P2a records the
  // statuses; it does not yet let an unmet one stop the completion.
  // The judgement is a durable request recorded in the commit; its runner runs beside the Report, and Recovery picks up
  // one a crash left unclaimed. A claim whose process died is not re-run (reconcileJudgements).
  if (committed.kind === "accepted" && input.state === "ready") void processJudgements(rt, input.ticketId).catch(rt.reportExtension);
  return { result: committed.kind, stage: committed.stage };
}

// The Ticket's live state document is task-scoped and goes when the period ends; this entry is kept for ever, so it
// carries what a later reader needs to tell how long a Ticket waited on a person: when the Report was accepted (the
// entry's own timestamp is when Main's queue placed it, later while Main is busy), the question asked, whether it
// blocks, which questions it opened, escalated or withdrew, and which stay open after it.
function reportEntryData(
  input: ReportInput,
  fields: {
    readonly evidence: string | null;
    readonly picture: JsonObject | undefined;
    readonly surface: JsonObject | undefined;
    readonly interviewSurface: JsonObject | undefined;
    readonly seq: number;
    readonly startThread: string;
    readonly replyThreads: string[];
    readonly at: number;
  },
  effect: ReportEffect,
  state: { readonly attention: TicketStateValue["attention"] },
) {
  return {
    ticketId: input.ticketId,
    state: input.state,
    text: input.text,
    evidence: fields.evidence,
    seq: fields.seq,
    startThread: fields.startThread,
    replyThreads: fields.replyThreads,
    at: fields.at,
    ...(fields.surface === undefined ? {} : { surface: fields.surface }),
    ...(fields.interviewSurface === undefined ? {} : { interview: fields.interviewSurface }),
    ...(fields.picture === undefined ? {} : { picture: fields.picture }),
    question: input.question?.trim() ?? null,
    blocking: input.blocking === true,
    ...(effect.opened === undefined ? {} : { opened: effect.opened.id }),
    ...(effect.openedQuestions.length < 2 ? {} : { openedQuestions: effect.openedQuestions.map((item) => item.id) }),
    ...(effect.escalated.length === 0 ? {} : { escalated: [...effect.escalated] }),
    ...(effect.withdrawn.length === 0 ? {} : { withdrawn: effect.withdrawn.map((item) => item.id) }),
    open: (state.attention?.open ?? []).map((item) => ({ id: item.id, blocking: item.blocking })),
    ...(input.heartbeat === true ? { heartbeat: true } : {}),
    ...(input.note === true ? { note: true } : {}),
  };
}

// A progress Report (a heartbeat or a note) belongs in the Ticket's own threads: naming where the person last wrote sent
// heartbeats to that thread, which can be the channel the request came from. Only a Report that answers names it.
function latestMessageOf(state: string, thread: string | undefined): string | undefined {
  return state === "progress" ? undefined : thread;
}
