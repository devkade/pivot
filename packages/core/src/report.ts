import type { JsonObject, TaskId } from "@earendil-works/pi-durable";
import { cardMarker, type InterviewInput, type Report, type ReportParts, type ReportPicture, type ReportSection, type ReportState } from "@pivot/extension-api";
import type { ReportResult, TicketStage } from "./api.ts";
import { applyReport, checkReportFields, endingOf, type ReportEffect, sameReport, statusOf } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc, TicketStateDoc, TicketThreadsDoc, type EndingState, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { diagramFenceProblem } from "./diagram-source.ts";
import { workRootOf } from "./executor-context.ts";
import { automaticWhenBusy } from "./input-mode.ts";
import { answerHow } from "./messages.ts";
import { runDoneCheck } from "./done-check.ts";
import { checkInterviewInput, lowerInterviewSurface, renderInterviewText, renderOpenQuestionsText } from "./interview-surface.ts";
import { checkWork } from "./report-checks.ts";
import { present, relayBlocks, remember, reportText, type ReportAssembly } from "./report-presentation.ts";
import { reportKorean } from "./report-emphasis.ts";
import { checkQuestionContext } from "./question-context.ts";
import { checkReportPicture } from "./report-picture.ts";
import { COMPLETION_RETIRED } from "./report-parts-schema.ts";
import { checkReportBody, checkReportParts, surfaceJson, tryLowerReportSurface } from "./report-surface.ts";
import { recordProgress } from "./progress-latch.ts";
import { checkProgressRate, nextProgressAt } from "./progress-rate.ts";
import { settleKeyOf, TicketSettled } from "./settle-signal.ts";
import { shortTitle, shownIn } from "./ticket-names.ts";
import { resolveTicketFile, ticketDirectoryOf, worktreeDirectoryOf, type TicketFileRoots } from "./ticket-files.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, findTicketIn, findTicketRead, inputOf, isEnded, stageOf } from "./ticket-lookup.ts";
import { reportSeqOf, setReportSeq } from "./period.ts";

const STATES: ReadonlySet<string> = new Set<ReportState>(["progress", "idle", "ready", "blocked", "failed", "dropped"]);

type Committed = {
  readonly kind: "accepted" | "ignored";
  readonly stage: TicketStage;
  // The Report repeated the latest accepted one in every field: nothing was written or relayed.
  readonly identical?: boolean;
  // When the Ticket accepts a limited progress Report again (epoch ms); absent when it accepts one now.
  readonly nextProgressAt?: number;
  // The period task an ending Report decides: its settle phase is woken with `TicketSettled` under this task's key.
  readonly settle?: number;
  // A non-ending Report changed open items or their blocking flags.
  readonly attention?: boolean;
  readonly activity?: { kind: "question" | "blocked" | "ready" | "failed"; id: string; seq: number; displayId: string };
};

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const windowOf = (lastAcceptedAt: number | undefined, now: number) => {
  const next = nextProgressAt(lastAcceptedAt, now);
  return next === undefined ? {} : { nextProgressAt: next };
};

// An ended period reads `open` when it failed: the Ticket stays retryable.
const endedStage = (state: EndingState): TicketStage => (state === "ready" ? "completed" : state === "dropped" ? "dropped" : "open");

type ReportInput = Report;

// Every file picture a new Report carries, in its slots, so admission checks the same files the Console later reads.
function reportFilePictures(input: {
  readonly picture: ReportPicture | undefined;
  readonly parts: ReportParts | undefined;
  readonly body: readonly ReportSection[] | undefined;
  readonly interview: InterviewInput | undefined;
}): readonly Extract<ReportPicture, { readonly type: "file" }>[] {
  const files: Extract<ReportPicture, { readonly type: "file" }>[] = [];
  const add = (picture: ReportPicture | undefined): void => {
    if (picture?.type === "file") files.push(picture);
  };
  add(input.picture);
  add(input.parts?.picture);
  for (const option of input.parts?.next?.options ?? []) add(option.preview);
  for (const section of input.body ?? []) {
    for (const block of section.visuals ?? []) if (block.kind === "picture") add(block.picture);
    if (section.proof?.kind === "picture") add(section.proof.picture);
  }
  for (const question of input.interview?.questions ?? []) for (const option of question.options ?? []) add(option.preview);
  return files;
}

// A new Report's file pictures must resolve now, inside the Ticket's own directory: a missing or escaping path would
// otherwise reach a person as a broken card. Stored Reports keep their text and pictures without this check.
async function checkReportFilePictures(rt: Runtime, ticketId: string, files: readonly Extract<ReportPicture, { readonly type: "file" }>[]): Promise<void> {
  if (files.length === 0) return;
  const record = await findTicketRead(rt.harness, ticketId);
  if (record === undefined) return;
  const recordDoc = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
  const ticketDir = ticketDirectoryOf(workRootOf(rt), ticketId);
  const roots: TicketFileRoots = {
    ticketDir,
    ...(recordDoc?.workingDir === undefined || recordDoc.workingDir === "" ? {} : { workingDir: recordDoc.workingDir }),
  };
  const worktreeDir = worktreeDirectoryOf(ticketDir, inputOf(record).workspace);
  const all = worktreeDir === undefined ? roots : { ...roots, worktreeDir };
  for (const picture of files) {
    const resolved = resolveTicketFile(all, picture.path);
    if (!resolved.ok) {
      throw new CoreError(
        "invalid_input",
        `report: picture path ${JSON.stringify(picture.path)}: ${resolved.message}; save the attachment in the Ticket's folder and give its relative path`,
      );
    }
  }
}

/** Evidence is literal text. Only Markdown surfaces can draw a diagram fence. */
function reportProse(text: string, parts: ReportParts | undefined, body: readonly ReportSection[] | undefined): readonly string[] {
  const prose = [text];
  if (parts?.how !== undefined) prose.push(parts.how);
  if (parts?.differences !== undefined) prose.push(parts.differences);
  const blocks = (body ?? []).flatMap((section) => [...(section.visuals ?? []), ...(section.proof === undefined ? [] : [section.proof])]);
  for (const block of blocks) if (block.kind === "markdown") prose.push(block.text);
  for (const section of body ?? []) prose.push(section.summary);
  return prose;
}

export async function report(rt: Runtime, input: ReportInput): Promise<ReportResult> {
  // Name the field that is wrong, not that something is required: a model fixes what the refusal names.
  if (typeof input?.ticketId !== "string" || input.ticketId === "") throw new CoreError("invalid_input", "report: ticketId is required (a nonempty Ticket id)");
  if (!STATES.has(input.state)) throw new CoreError("invalid_input", `report: state must be one of ${[...STATES].join(", ")}, got ${JSON.stringify(input.state)}`);
  if (typeof input.text !== "string") throw new CoreError("invalid_input", "report: text is required (the summary a person reads)");
  if (input.evidence !== undefined && typeof input.evidence !== "string") throw new CoreError("invalid_input", "report: evidence must be a string");
  checkReportFields(input);
  // The fixed completion field is gone: a Report that still sends it is told the shape that replaces it.
  if ((input as { readonly completion?: unknown }).completion !== undefined) {
    throw new CoreError("invalid_input", `report: ${COMPLETION_RETIRED}`);
  }
  checkWork(input.work);
  const normalized = input.picture === undefined ? undefined : checkReportPicture(input.picture);
  const parts = input.parts === undefined ? undefined : checkReportParts(input.parts, normalized);
  // A Report says its body once: the ordered sections of a new Report, or the older fixed-order parts that carry one
  // picture, never both, because the console would have to guess which order a person reads.
  const body = input.body === undefined ? undefined : checkReportBody(input.body, { visualLead: endingOf(input.state) !== undefined });
  if (body !== undefined && (parts !== undefined || normalized !== undefined)) {
    throw new CoreError("invalid_input", "report: send body or parts, never both; a Report's body is the sections in the order it is read");
  }
  // The page draws a closed `mermaid` fence in a Report's prose as a diagram too, so a fence nothing could draw is
  // refused for the same reason a picture's source is: the reader would otherwise get the same note and the same text.
  for (const prose of reportProse(input.text, parts, body)) {
    const problem = diagramFenceProblem(prose);
    if (problem !== undefined) throw new CoreError("invalid_input", `report: ${problem}`);
  }
  // Trimmed text and a resolved choice/text kind: the attention reducer and the surface both read this value, never the
  // model's raw input.
  const interview = input.interview === undefined ? undefined : checkInterviewInput(input.interview);
  const checked = interview === undefined ? input : { ...input, interview };
  checkQuestionContext(checked);
  await checkReportFilePictures(rt, input.ticketId, reportFilePictures({ picture: normalized, parts, body, interview }));
  // The validated picture is JSON by construction; only its `readonly` arrays keep it out of the document's JsonObject.
  const picture = normalized === undefined ? undefined : (normalized as unknown as JsonObject);
  const ending = endingOf(input.state);

  function lower(seq: number, evidence: string | null, rendered: ReportAssembly | undefined = assembly) {
    if (parts === undefined && rendered === undefined && interview === undefined) return undefined;
    const surface = tryLowerReportSurface({
      ticketId: input.ticketId,
      seq,
      text: input.text,
      evidence,
      parts,
      blocks: rendered?.blocks,
      body: rendered?.sections,
      picture: normalized,
    });
    if (surface === undefined && (parts !== undefined || rendered !== undefined)) {
      throw new CoreError("invalid_input", "report: the body or parts do not fit a stored surface (64 KiB and 2,000 nodes); shorten the summary, evidence or picture");
    }
    return surface;
  }

  // Check the submitted surface before running a command. The final sequence and measured evidence can change its size.
  const builtinContract = rt.options.builtinExecutor?.reportContract === "sections/1";
  let structured = false;
  const assembly = body !== undefined || input.context !== undefined || input.parts !== undefined || input.picture !== undefined || builtinContract
    ? await rt.harness.commit(async tx => {
        const record = await findTicketIn(tx, input.ticketId);
        if (!record) throw new CoreError("unknown_ticket", `report: no Ticket ${input.ticketId}`);
        const ticket = inputOf(record);
        structured = builtinContract && (ticket.executor ?? rt.options.defaultExecutor ?? "builtin") === "builtin";
        return present(input, ticket, {}, body, structured);
      }, CTX)
    : undefined;
  const doneCheck = input.state === "ready" ? await runDoneCheck(rt, input.ticketId, (seq) => lower(seq, input.evidence ?? null, assembly)) : undefined;
  if (doneCheck?.kind === "refused") return { result: "refused", stage: "open", check: doneCheck.check };
  const gateLine = doneCheck?.kind === "accepted" ? doneCheck.line : undefined;
  const evidence = gateLine === undefined ? (input.evidence ?? null) : input.evidence ? `${input.evidence}\n\n${gateLine}` : gateLine;
  const verification = gateLine === undefined
    ? `no independent check; ${input.evidence?.trim() ? "Executor evidence only" : "no evidence supplied"}`
    : `Pivot measured the done-when command only; ${input.evidence?.trim() ? "additional Executor evidence" : "no Executor evidence"}; no independent review of the work`;

  await rt.failpoint("report.before-commit");
  const committed = await rt.harness.commit(async (tx): Promise<Committed> => {
    const record = await findTicketIn(tx, input.ticketId);
    if (!record) throw new CoreError("unknown_ticket", `report: no Ticket ${input.ticketId}`);
    if (isEnded(record)) return { kind: "ignored", stage: stageOf(record, null) };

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
    if (doneCheck && doneCheck.taskId !== record.id) return { kind: "ignored", stage: stageOf(record, recorded) };
    if (recorded !== null) return { kind: "ignored", stage: endedStage(recorded.state ?? "ready"), settle };
    if (doneCheck?.kind === "stale") return { kind: "ignored", stage: "open" };
    const latest = state.latestReport;
    const now = rt.now();
    const limited = input.state === "progress" && !input.question?.trim() && interview === undefined;
    const progress = await tx.doc(TicketRecordDoc, input.ticketId, null);
    // A repeat is judged before the interval: telling the model the Report was already accepted, and to send nothing,
    // is more use than a wait for a Report that would change nothing.
    if (sameReport(latest, checked)) return { kind: "ignored", stage: "open", identical: true, ...windowOf(progress.lastProgressReportAt, now) };
    if (limited) checkProgressRate(progress.lastProgressReportAt, now);
    // #701: the mode this Report joins a run that is going with, read here with the commit's other reads (the admission
    // is its last write): `followUp` while that run is young, `steer` once it has outlasted the wait budget.
    const whenBusy = await automaticWhenBusy(tx, rt.root.id, now);
    // The Ticket's one counter (TicketRecordDoc) is what keeps a relay key unique across generations; nothing mirrors it.
    const seq = (await reportSeqOf(tx, input.ticketId)) + 1;
    // The Report's surface is built here, where the sequence number and the acceptance time exist. It is data only:
    // the Executor wrote the parts, the core owns the layout and the Ticket facts. Only a Report with parts or an
    // interview needs one: a plain Report draws from its own text, evidence and picture, so storing its surface would
    // pay for a drawing nothing reads. Text and evidence are not capped by the Report contract, so a legacy Report
    // whose surface cannot fit them is stored without one and draws as text. Explicit parts are the new write
    // contract: if they cannot be stored as a surface, the call is refused before the Ticket state changes so the
    // Executor can shorten the content in the same call (design #4.5).
    const ticket = inputOf(record);
    const history = state.reportHistory ?? {};
    const rendered = present(checked, ticket, history, body, structured);
    const lowered = lower(seq, evidence, rendered);
    state.reportHistory = remember(history, input, seq);
    const surface = lowered === undefined ? undefined : surfaceJson(lowered);
    const effect = applyReport(state, checked, seq, now);
    await setReportSeq(tx, input.ticketId, seq);
    // The interview's own surface binds to the questions the reducer opened in this same commit. A question already open
    // keeps its id, so the Interview the page draws and the Inbox row name the same item.
    const plain = input.context && input.question ? state.attention?.open.find((item) => item.text === input.question?.trim()) : undefined;
    const answerForm = interview ?? (plain && {
      questions: [plain.options
        ? { text: plain.text, options: plain.options }
        : { text: plain.text, ...(plain.number === undefined ? {} : { number: plain.number }), input: plain.input ?? "long" as const }],
    });
    const interviewSurfaceValue =
      answerForm === undefined
        ? undefined
        : lowerInterviewSurface({
            ticketId: input.ticketId,
            seq,
            interview: answerForm,
            questions: answerForm.questions.map((question) => {
              const item = state.attention?.open.find((open) => open.text === question.text);
              if (item === undefined) throw new CoreError("invalid_input", "report: interview question did not open");
              item.surfaceSeq = seq;
              return { id: item.id, blocking: item.blocking };
            }),
          });
    const interviewSurface = interviewSurfaceValue === undefined ? undefined : surfaceJson(interviewSurfaceValue);
    // P7's progress signal, moved by the accepted commit that records the Report, never by a skipped or ignored one.
    if (input.state === "progress") state.lastProgressAt = recordProgress(state, now);
    if (limited) progress.lastProgressReportAt = now;
    const progressWindow = windowOf(progress.lastProgressReportAt, now);
    state.latestReport = {
      state: input.state,
      text: input.text,
      evidence,
      receivedAt: now,
      seq,
      ...(input.work ? { work: input.work } : {}),
      ...(input.context === undefined ? {} : { context: input.context }),
      question: input.question?.trim() ?? null,
      blocking: input.blocking === true,
      withdraw: [...(input.withdraw ?? [])],
      ...(parts === undefined ? {} : { parts: parts as unknown as JsonObject }),
      ...(body === undefined ? {} : { body: body as unknown as JsonObject }),
      // No surface here: the page draws the Durable entry's copy, and nothing reads one from the Ticket's state. The
      // parts and the interview stay because a repeat is recognised against them.
      ...(interview === undefined ? {} : { interview: interview as unknown as JsonObject }),
      ...(picture === undefined ? {} : { picture }),
    };
    if (ending !== undefined) state.result = { state: ending, text: input.text, evidence, at: now, seq };

    const { startThread } = ticket;
    const hasChannel = rt.channel(ticket.source.entry) !== undefined;
    const requestId = `report:${input.ticketId}:${seq}`;
    const fields = { evidence, picture, surface, interviewSurface, seq, startThread, at: now };
    // A data-only write is visible immediately without giving a concurrent Main run a new reply destination. A progress
    // Report that changes no question stays in history when its Ticket has no channel to answer in: the person reads it
    // in the console, and no Main turn is spent relaying it. An idle Report is passive wherever it comes from.
    if (!effect.changed && interview === undefined && (input.state === "idle" || (input.state === "progress" && !hasChannel))) {
      await rt.root.admit(tx, {
        type: "write", requestId,
        entry: { kind: "pivot.status", data: reportEntryData(input, { ...fields, replyThreads: [] }, effect, state) },
      });
      return { kind: "accepted", stage: "open", ...progressWindow };
    }
    const threads = (await tx.doc(TicketThreadsDoc, input.ticketId, null)).threads;
    const attached = threads.filter((thread) => thread.kind === "attached").map((thread) => thread.threadKey);
    const latestMessage = latestMessageOf(input.state, state.deliveries?.at(-1)?.threadKey ?? ticket.resume?.threadKey);
    const replyThreads = [startThread, ...attached, ...(latestMessage === undefined ? [] : [latestMessage])];
    const threadsLine = [
      `threads: start ${startThread}`,
      ...(attached.length > 0 ? [`attached ${attached.join(", ")}`] : []),
      ...(latestMessage === undefined ? [] : [`latest message from ${latestMessage}`]),
    ].join("; ");
    // The questions the relay must carry, as the Ticket now holds them: the ones it opened, the open ones it named (a
    // revised or repeated question keeps the choices the Ticket offers) and every open item it escalated (a blocked
    // Report turns them all blocking), each once by id. Main's own question list below stays the news: opened or newly
    // blocking.
    const named = new Set([
      ...(input.question === undefined ? [] : [input.question.trim()]),
      ...(interview?.questions ?? []).map((question) => question.text.trim()),
    ]);
    const escalatedIds = new Set(effect.escalated);
    const relayQuestions = [...new Map([
      ...effect.openedQuestions,
      ...(state.attention?.open ?? []).filter((item) => named.has(item.text.trim()) || escalatedIds.has(item.id)),
    ].map((item) => [item.id, item])).values()];
    const questionLines =
      ending === undefined
        ? [
            ...[...effect.openedQuestions, ...(state.attention?.open ?? []).filter((item) => escalatedIds.has(item.id))].map(
              (item) => [
                `question ${item.id} (${item.blocking ? "blocking" : "non-blocking"}): ${oneLine(item.text)}`,
                ...(item.options === undefined ? [] : [
                  ...item.options.map((option) => `  ${option.key}: ${oneLine(option.label)} — ${oneLine(option.result)}`),
                  "  선택 안함 (none of these)",
                  "  Reply with 선택: <option or 선택 안함> / 추가 의견: <optional comment>. Free text is also accepted.",
                ]),
              ].join("\n"),
            ),
            ...effect.withdrawn.map((item) => `question ${item.id} withdrawn: ${oneLine(item.text)}`),
          ]
        : [];
    const displayId = await shownIn(tx, input.ticketId);
    const proof = evidence;
    const relayKo = reportKorean(ticket.reportLanguage, input.text);
    const openNow = state.attention?.open ?? [];
    const currentGeneration = openNow.length === 0 ? undefined : Math.max(...openNow.map((item) => item.surfaceSeq ?? item.seq));
    const cardText =
      interviewSurfaceValue !== undefined
        ? renderInterviewText(interviewSurfaceValue, {
            ticketId: input.ticketId,
            seq,
            ...(ticket.reportLanguage === undefined ? {} : { reportLanguage: ticket.reportLanguage }),
            ko: relayKo,
            open: openNow.map((item) => item.id),
          }).text
        : relayQuestions.length > 0
          ? renderOpenQuestionsText(relayQuestions, { ko: relayKo }).text
          : undefined;
    const relayedBlocks = rendered === undefined ? [] : relayBlocks(rendered);
    const textBase = input.state !== "idle" && (rendered !== undefined || cardText !== undefined)
      ? reportText(checked, relayedBlocks, proof, relayKo, relayQuestions, cardText)
      : undefined;
    const exact = textBase;
    // The machine marker rides only the relay the messenger is asked to post; Main's own copy of the card is clean.
    // The messenger strips it before posting and remembers its ticketId+generation, so a numbered reply names the card.
    const relayText = exact !== undefined && cardText !== undefined && currentGeneration !== undefined && hasChannel
      ? `${exact}\n${cardMarker(input.ticketId, currentGeneration)}`
      : exact;
    const asked = input.question !== undefined || interview !== undefined || effect.escalated.length > 0;
    const relay = relayText && hasChannel ? { ref: requestId, text: relayText, thread: asked ? startThread : latestMessage ?? startThread } : undefined;
    // The submission record takes its mode from this admission (#695), so a reader of `pivot.submission` sees which mode
    // a Report was admitted with.
    rt.observations.admitted(requestId, { whenBusy });
    await rt.root.admit(tx, {
      type: "input",
      content: [
        `[report ticket ${displayId}] state: ${input.state}; ${answerHow(startThread, hasChannel)}`,
        ...(relay ? [`reportRef=${relay.ref} threadKey=${relay.thread}`] : []),
        exact ?? input.text,
        ...(exact || evidence === null ? [] : [`evidence: ${evidence}`]),
        ...(input.state === "ready" ? [`verification: ${verification}`] : []),
        ...(exact && input.context ? [
          ...(answerForm?.questions ?? []).map(q => state.attention?.open.find(item => item.text === q.text)).flatMap(q => q ? [`question ${q.id} (${q.blocking ? "blocking" : "non-blocking"})`] : []),
          ...effect.withdrawn.map(item => `question ${item.id} withdrawn`),
        ] : questionLines),
        `status: ${statusOf(undefined, state)}`,
        `title: ${shortTitle(ticket.title, ticket.brief)}`,
        threadsLine,
      ].join("\n"),
      requestId,
      whenBusy, onAbort: "keep",
      entry: {
        kind: "pivot.report",
        data: { ...reportEntryData(input, { ...fields, replyThreads }, effect, state), ...(relay ? { relay } : {}) },
      },
    });
    const kind = input.state === "ready" || input.state === "failed" || input.state === "blocked" ? input.state
      : effect.openedQuestions.length || effect.escalated.length ? "question" : undefined;
    return {
      ...(kind ? { activity: { kind, id: requestId, seq, displayId } } : {}),
      kind: "accepted",
      stage: ending === undefined ? "open" : endedStage(ending),
      settle: ending === undefined ? undefined : settle,
      attention: ending === undefined && effect.changed,
      ...progressWindow,
    };
  }, CTX);

  if (committed.activity) rt.publish({ version: 1, ticketId: input.ticketId, ...committed.activity });
  if (committed.kind === "accepted" && committed.settle !== undefined) await rt.failpoint("report.after-commit");
  else if (committed.kind === "accepted" && committed.attention === true) await rt.failpoint("report.after-attention-commit");
  // The commit recorded the result; the period's settle phase waits on this key. Delivered after the commit, so a Report
  // that recorded nothing sends nothing. A Report the commit ignored because the result was already recorded still sends
  // it: the key holds one value, so a second delivery is a duplicate the period wakes on once.
  if (committed.settle !== undefined) await rt.harness.signal(committed.settle as TaskId, TicketSettled, settleKeyOf(committed.settle), {}, CTX);
  return {
    result: committed.kind,
    stage: committed.stage,
    ...(committed.identical ? { identical: true as const } : {}),
    ...(committed.nextProgressAt === undefined ? {} : { nextProgressAt: committed.nextProgressAt }),
  };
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
    ...(input.context === undefined ? {} : { context: input.context }),
    ...(fields.interviewSurface === undefined ? {} : { interview: fields.interviewSurface }),
    ...(fields.picture === undefined ? {} : { picture: fields.picture }),
    question: input.question?.trim() ?? null,
    blocking: input.blocking === true,
    ...(effect.opened === undefined ? {} : { opened: effect.opened.id }),
    ...(effect.openedQuestions.length < 2 ? {} : { openedQuestions: effect.openedQuestions.map((item) => item.id) }),
    ...(effect.escalated.length === 0 ? {} : { escalated: [...effect.escalated] }),
    ...(effect.withdrawn.length === 0 ? {} : { withdrawn: effect.withdrawn.map((item) => item.id) }),
    open: (state.attention?.open ?? []).map((item) => ({ id: item.id, blocking: item.blocking })),
  };
}

// An interim Report belongs in the Ticket's own threads, not the channel the request came from.
// Only a Report that answers names the latest message's thread.
function latestMessageOf(state: string, thread: string | undefined): string | undefined {
  return state === "progress" ? undefined : thread;
}
