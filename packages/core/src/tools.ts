import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { createCompactionNoticeHook } from "./compaction-notice.ts";
import { relayOverflowHook } from "./overflow.ts";
import { toolErrorHook } from "./main-cache.ts";
import { createRequestLabelHook } from "./request-labels.ts";
import type { Tx } from "@earendil-works/pi-durable";
import { arr, bool, compile, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { CORE_EXTENSION_NAMES, parseCardMarker, threadKey } from "@pivot/extension-api";
import type { CreateTicketResult } from "./api.ts";
import { CTX } from "./ctx.ts";
import { ReceiptDoc, ThreadDoc, TriggerDoc, threadChannelOf } from "./docs.ts";
import { THINKING_LEVELS } from "./agent-settings.ts";
import { CoreError } from "./errors.ts";
import type { JobTask } from "./job-task.ts";
import type { JobOrigin } from "./docs.ts";
import { isJobGroupLeader, openJobIn } from "./jobs.ts";
import { parseTriggerRefs, replyMessageId, threadDocKeyOf, triggerKeyOf, type TriggerRefParse } from "./ids.ts";
import { resolveLegacyExtension } from "./migrate-identity.ts";
import { createdText } from "./messages.ts";
import { shortTitle } from "./ticket-names.ts";
import { ticketIdFrom } from "./slug.ts";
import type { Runtime } from "./runtime-context.ts";
import { LIST_MAX_LIMIT, LIVE_STATUSES, TICKET_STATUSES } from "./search.ts";
import { PROGRESS_TEXT_MAX } from "./progress.ts";
import { EndExecutorRound, endExecutorRound } from "./executor-round.ts";
import type { createTicketTasks } from "./ticket-task.ts";
import { formatEntryWindow, formatHealth, formatPage, formatTicket } from "./view-text.ts";
import { readPrompt } from "./prompt-files.ts";
import { ENTRY_WINDOW_MAX, readEntryWindow } from "./entries.ts";
import { questionContextSchema } from "./question-context.ts";
import { checkInterviewInput, interviewInputSchema, interviewQuestionSchema } from "./interview-surface.ts";
import { MAX_OPEN_QUESTIONS } from "./questions.ts";
import { askMainQuestions, closeMainQuestions } from "./main-questions.ts";
import { approveDecision, decisionScopeText, decisionSourceText, denyDecision, formatDecisions, readDecisions, requestDecision, revokeApproval, useApproval } from "./decisions.ts";
import { formatWaiting } from "./view-text.ts";
import { DONE_WHEN_MAX_CHARS, doneCheckRefusalText } from "./done-check.ts";
import { checkReportPicture, refuseOldPicturePreviews, refuseOldPictureShape } from "./report-picture.ts";
import { isRecord } from "./type-guards.ts";
import { reportPictureSchema } from "./report-picture-schema.ts";
import { REPORT_BODY_SHAPES, REPORT_PARTS_SHAPES, reportBodySchema, reportPartsSchema } from "./report-parts-schema.ts";
import { bodyShapeHint, checkReportBody, checkReportParts, schemaPath } from "./report-surface.ts";
import { toolSections } from "./tool-sections.ts";
import { checkObservation, COMPLETION_SHAPE, completionSchema, workSchema } from "./completion.ts";
import { findTicketIn, findTicketRead, inputOf } from "./ticket-lookup.ts";
import { briefOverlap, overlapCheck } from "./file-overlap.ts";
import { cardThreadsOf, type ReportRelay, wrongThread } from "./reply-threads.ts";

async function requiresReport(runtime: Runtime, ticketId: string): Promise<boolean> {
  if (runtime.options.builtinExecutor?.reportContract !== "completion/1") return false;
  return runtime.harness.commit(async tx => {
    const record = await findTicketIn(tx, ticketId);
    return !!record && (inputOf(record).executor ?? runtime.options.defaultExecutor ?? "builtin") === "builtin";
  }, CTX);
}

const REPORT_STATES = ["progress", "idle", "ready", "blocked", "failed", "dropped"] as const;

const reportParameters = obj({
  state: oneOf(REPORT_STATES, { description: "progress, idle, ready, blocked, failed or dropped" }),
  text: str({ description: "The summary a person reads; required on every Report" }),
  evidence: opt(str({ description: "On ready: verification from the real surface; tests, lint, typecheck and CI go in one `checks:` line in `text`" })),
  body: opt(reportBodySchema),
  parts: opt(reportPartsSchema),
  picture: opt(reportPictureSchema),
  question: opt(str({ description: "One short decision for a person. Supply context separately and summarize it in Report text. Work that does not need the answer continues" })),
  context: opt(questionContextSchema),
  completion: opt(completionSchema),
  work: opt(workSchema),
  interview: opt(interviewInputSchema),
  blocking: opt(bool({ description: "With question: nothing more can happen until it is answered (implied by state blocked)" })),
  withdraw: opt(arr(str(), { description: "Ids of your open questions you no longer need answered" })),
});
const progressParameters = obj({
  work: opt(workSchema),
  evidence: opt(str({ maxLength: 1000, description: "The observed record, output or measurement supporting the update" })),
  text: str({ maxLength: PROGRESS_TEXT_MAX, description: "The findings, decisions, scope changes or milestones since your last progress report, and what they change. Not a step or liveness update." }),
});
const reportValidator = compile(reportParameters, { coerce: true });
const progressValidator = compile(progressParameters, { coerce: true });

const REPORT_FIELDS = Object.keys((reportParameters as unknown as { properties: Record<string, unknown> }).properties).join(", ");

// A schema refusal names the offending field and the shape that field takes, so the model can build the next call from
// the refusal instead of guessing the keys a second time.
function reportArgsRefusal(errors: readonly { readonly path: string; readonly message: string }[]): string {
  const hints = new Set<string>();
  for (const error of errors) {
    const path = schemaPath(error.path);
    if (path === "body" || path.startsWith("body.")) hints.add(bodyShapeHint());
    else if (path === "completion" || path.startsWith("completion.")) hints.add(`completion is ${COMPLETION_SHAPE}`);
    else if (path === "parts" || path.startsWith("parts.")) hints.add(`parts is ${REPORT_PARTS_SHAPES}`);
    else if (path === "context" || path.startsWith("context.")) hints.add('context (question/1) is {version:"question/1", goal, progress, issue, evidence, recommendation}');
    else if (path === "interview" || path.startsWith("interview.")) hints.add('interview is {title?, questions:[{text, kind?:"choice"|"text", options?:[{key, label, result, recommended?, pros?, cons?}], input?:"short"|"long"|"number"|"date", blocking?, required?}]}');
    else if (path === "state") hints.add(`state is one of ${REPORT_STATES.join(", ")}`);
    else hints.add(`report fields: ${REPORT_FIELDS}; state and text are required on every Report, and body carries the rest`);
  }
  return `report: ${errors.map((error) => `${schemaPath(error.path)} ${error.message}`).join("; ")}. ${[...hints].join(". ")}`;
}

function progressArgsRefusal(errors: readonly { readonly path: string; readonly message: string }[]): string {
  return `progress: ${errors.map((error) => `${schemaPath(error.path)} ${error.message}`).join("; ")}. progress fields: text (required, at most 600 characters), evidence? (verbatim observed output, at most 1000 characters), work? {branch, pullRequest, ci, merge}`;
}

/** The tool-only seam the shell runner calls, in either role, when a command outlives its call (`jobs.ts`). */
export const SHELL_JOB_OPEN = "shell_job_open";

// Raw entries read back for the origin: enough to cover one Main turn's cards, not enough to walk the conversation.
const ORIGIN_ENTRIES = 40;

// What Main's run that started the command was answering: the newest Trigger card, else the newest Report relay. The
// job's end names the thread the person asked in, so it is read from Main's own history rather than guessed from the call.
async function originOf(tx: Tx, conversationId: Parameters<Tx["latestEntryId"]>[0]): Promise<JobOrigin> {
  const page = await tx.scanEntries({ conversationId, order: "descending" }, ORIGIN_ENTRIES);
  for (const entry of page.items) {
    if (entry.kind === "pivot.trigger") {
      const data = entry.data as { triggerRef?: string; threadKey?: string; text?: string };
      if (typeof data?.triggerRef === "string") return { kind: "trigger", triggerRef: data.triggerRef, threadKey: data.threadKey ?? "", text: data.text ?? "" };
    }
    if (entry.kind === "pivot.report") {
      const data = entry.data as { ticketId?: string };
      if (typeof data?.ticketId === "string") return { kind: "report", ticketId: data.ticketId };
    }
  }
  return { kind: "none" };
}

const text = (value: string, isError = false) => ({
  output: [{ type: "text" as const, text: value }],
  ...(isError ? { isError: true as const } : {}),
});

function failure(error: unknown) {
  if (error instanceof CoreError) return text(`${error.code}: ${error.message}`, true);
  throw error;
}

// What a model reads about a triggerRef. "entry:triggerId" alone was read as a literal `entry:` prefix: on the verify host
// on 2026-11-20 Main's first create_ticket sent `entry:<entry id>:<id>` in 2 of 3 runs. An example of the shape says that
// `entry` is the place of the entry id the card shows. The example is made up, and names no platform (B5).
const TRIGGER_REF_SHAPE = "entry:triggerId as the trigger card shows it (e.g. chat:1234567890)";

// A Trigger the core never received, told to the model that named it. The core's own text points a caller at `receive`,
// which is no tool, and Main went looking for one; the model is told to copy the ref from the card instead.
function triggerFailure(error: unknown, ref: string) {
  if (error instanceof CoreError && error.code === "unknown_trigger") {
    return text(`unknown_trigger: no message ${JSON.stringify(ref)} was received; use the triggerRef shown on the trigger card, ${TRIGGER_REF_SHAPE}`, true);
  }
  // A message whose own source gave it no permission to start a Ticket (#692): a schedule that was set with no standing
  // brief to start work. The model is told what to do instead, since no parameter it can change would make this one start.
  if (error instanceof CoreError && error.code === "no_start_permission") {
    return text(`no_start_permission: this message's own source does not allow starting a Ticket from it; start Tickets only from a message that does, such as a person's. Do the work the brief names, or tell the person why it could not start`, true);
  }
  return failure(error);
}

// Legacy slug-id inputs are unwrapped here; the shared API boundary resolves T-number aliases from the store.
// Results use the persisted displayId, so the model can name the same short identity the person sees.
const idOf = (shown: string): string => ticketIdFrom(shown);

// What a triggerRef names, as the store can verify it: `entry:triggerId` at its first colon or, when the first part also
// resolves as a pre-03 package name, the legacy `extension:instance:triggerId` reading (ids.ts `parseTriggerRefs`). A
// schedule's ref is `schedule:schedule:<id>:<ms>`, which reads both ways; the reading the core actually received is the
// message the model meant (#692), and with neither received the current reading is the one the refusal names.
async function triggerRefIn(runtime: Runtime, ref: string): Promise<TriggerRefParse | undefined> {
  const readings = parseTriggerRefs(ref, (name) => resolveLegacyExtension(name, runtime.options.migrateIdentity ?? {}));
  if (readings.length === 0) return undefined;
  for (const reading of readings) {
    if ((await runtime.harness.snapshot(TriggerDoc, triggerKeyOf(reading.source, reading.triggerId), CTX))?.received === true) return reading;
  }
  return readings[0];
}

type ListArgs = { readonly [K in "text" | "threadKey" | "cursor"]?: string | undefined } & { readonly limit?: number; readonly status?: readonly (typeof TICKET_STATUSES)[number][] };

// The `tickets` query of `read_tickets`' list mode. No filter at all is the question "what is going on": the unfinished
// Tickets, the listing this tool absorbed when list_tickets was removed. Any filter searches every Ticket, finished ones included.
function listQuery(args: ListArgs) {
  const words = args.text?.trim() ?? "";
  const statuses = args.status ?? [];
  const unfiltered = words === "" && args.threadKey === undefined && statuses.length === 0;
  return {
    kind: "tickets" as const,
    activity: true,
    where: unfiltered
      ? { status: LIVE_STATUSES }
      : {
          ...(words === "" ? {} : { text: words }),
          ...(args.threadKey === undefined ? {} : { threadKey: threadKey(args.threadKey) }),
          ...(statuses.length === 0 ? {} : { status: statuses }),
        },
    ...(args.limit === undefined ? {} : { limit: args.limit }),
    ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
  };
}
async function shownId(runtime: Runtime, ticketId: string): Promise<string> {
  return (await runtime.api.read({ kind: "ticket", ticketId }))?.displayId ?? ticketId;
}

async function ticketOpeningResult(runtime: Runtime, result: CreateTicketResult, title: string): Promise<string> {
  const thread = result.created ? await runtime.harness.snapshot(ThreadDoc, threadDocKeyOf(result.startThread), CTX) : undefined;
  const hasChannel = thread !== undefined && runtime.channel(threadChannelOf(thread)) !== undefined;
  const view = await runtime.api.read({ kind: "ticket", ticketId: result.ticketId });
  return createdText(view?.displayId ?? result.ticketId, result.created, result.startThread, view?.title ?? title, hasChannel, result.opening);
}

// #694: the warning line on a create_ticket result whose brief names a file another open Ticket or pull request is
// already changing. It is a warning beside the created Ticket, never a refusal, and a repository the host cannot read
// (or a Ticket with no workspace) warns about nothing: the Ticket is created either way.
async function briefWarning(runtime: Runtime, ticketId: string, brief: string): Promise<string> {
  try {
    const record = await findTicketRead(runtime.harness, ticketId);
    const workspace = record === undefined ? undefined : inputOf(record).workspace;
    if (workspace === undefined) return "";
    const line = await briefOverlap(runtime, { ticketId, branch: workspace.branch, root: workspace.root, brief });
    return line === "" ? "" : `\n${line}`;
  } catch {
    return "";
  }
}

export function createCoreExtensions(runtimeOf: () => Runtime, tasks: ReturnType<typeof createTicketTasks> & { readonly Job: JobTask }) {
  const createTicketTool = defineTool({
    name: "create_ticket",
    description: readPrompt("tools/create_ticket.md"),
    parameters: obj({
      triggerRef: str({ description: `The triggerRef shown on the message, ${TRIGGER_REF_SHAPE}` }),
      brief: str({ description: "What the Executor Session must do, complete enough to work from alone" }),
      title: opt(str({ description: "3–5 words (2 for a compact phrase), at most 64 characters, in the person's language, ending in a noun or nominal action. Name the work, never copy brief instructions or paths" })),
      slug: opt(str({ description: "The same work as 2–5 English keywords for a branch slug, not a sentence or path" })),
      index: opt(int({ minimum: 0, description: "Separates several tickets from one message; default 0" })),
      executor: opt(str({ description: "The id of the Executor to run it on, from the executors line of the trigger card; omit for the default" })),
      model: opt(obj({
        provider: str({ description: "Pi provider id for the model the person requested" }),
        model: str({ description: "Model id in that provider" }),
      }, { description: "Set only when the person explicitly asked for a model for this work; never choose one on your own judgement. Omit to use the configured Executor model" })),
      thinkingLevel: opt(oneOf(THINKING_LEVELS, { description: "Set only when the person explicitly asked for a thinking level for this work; never choose one on your own judgement. Omit to use the Executor's configured level" })),
      doneWhen: opt(
        str({
          maxLength: DONE_WHEN_MAX_CHARS,
          description:
            "One shell command that must pass before the ticket's ready report counts, such as `pnpm run check:static`. Set it only when the person's own words name a check or name passing tests as the end of the work; never invent one. One line; chain with && or ;.",
        }),
      ),
      workspace: opt(
        obj({
          path: str({ description: "Absolute path of the git repository the work is in, from evidence in the request" }),
          branch: opt(str({ description: "The new branch of the ticket's worktree; default pivot/<slug>-<id>" })),
          base: opt(str({ description: "The commit or ref the branch starts from; default the remote's default branch, fetched first" })),
        }),
      ),
    }),
    replay: "safe",
    async execute(args) {
      const runtime = runtimeOf();
      const parsed = await triggerRefIn(runtime, args.triggerRef);
      if (!parsed) return text(`invalid_input: triggerRef must look like ${TRIGGER_REF_SHAPE}`, true);
      try {
        const result = await runtime.api.createTicket({
          source: parsed.source,
          triggerId: parsed.triggerId,
          brief: args.brief,
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.slug === undefined ? {} : { slug: args.slug }),
          ...(args.index === undefined ? {} : { index: args.index }),
          ...(args.executor === undefined ? {} : { executor: args.executor }),
          ...(args.model === undefined ? {} : { model: args.model }),
          ...(args.thinkingLevel === undefined ? {} : { thinkingLevel: args.thinkingLevel }),
          ...(args.doneWhen === undefined ? {} : { doneWhen: args.doneWhen }),
          ...(args.workspace === undefined ? {} : { workspace: args.workspace }),
        });
        return text(`${await ticketOpeningResult(runtime, result, shortTitle(args.title, args.brief))}${await briefWarning(runtime, result.ticketId, args.brief)}`);
      } catch (error) {
        return triggerFailure(error, args.triggerRef);
      }
    },
  });

  const deliverTool = defineTool({
    name: "deliver",
    description: readPrompt("tools/deliver.md"),
    parameters: obj({
      triggerRef: opt(str({ description: `Give this or mainNote, never both. The triggerRef of the message to hand over, ${TRIGGER_REF_SHAPE}` })),
      mainNote: opt(
        str({
          description:
            "Your own message to the ticket's Executor, for context or a follow-up you already hold when no person's message asks for it (a repair you made, a Report you extracted). It reaches the Executor marked as Main's, never as the person's words. Give this, or triggerRef, never both",
        }),
      ),
      ticketId: str({ description: "The ticket to hand a message to, as T-11, a legacy slug-id or its bare id: a candidate shown with that message, or any ticket for mainNote" }),
      attachThread: opt(bool({ description: "Also follow the message's thread with this ticket; default false. With triggerRef only" })),
      answers: opt(
        arr(str(), {
          description:
            "Ids of the ticket's open questions this message answers, as listed on the candidate card. Only when the message plainly answers them; never guess. Omit for an ordinary follow-up. With triggerRef only",
        }),
      ),
      context: opt(str({ description: "Your own reading of the message in a few sentences: what it points back at and what the person wants. Shown to the executor as your interpretation, after the person's words. With triggerRef only" })),
      pointsAt: opt(str({ description: `The triggerRef of an earlier message this one points back at, ${TRIGGER_REF_SHAPE}; its text is quoted to the executor. With triggerRef only` })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      if (args.triggerRef !== undefined && args.mainNote !== undefined) {
        return text("invalid_input: deliver needs either triggerRef (a person's message to hand over) or mainNote (your own message to the ticket), never both", true);
      }
      if (args.mainNote !== undefined) {
        const extra = (["attachThread", "answers", "context", "pointsAt"] as const).filter((name) => args[name] !== undefined);
        if (extra.length > 0) return text(`invalid_input: mainNote is your message itself; ${extra.join(", ")} go with triggerRef`, true);
        try {
          const result = await runtime.api.deliver({
            ticketId: idOf(args.ticketId),
            // The call's own id names the note: a replayed tool call hands the same note over once.
            note: { text: args.mainNote, key: `${api.taskId}:${api.callId}` },
          });
          const shown = await shownId(runtime, result.ticketId);
          if (result.result === "delivered") return text(`ticket ${shown}: your note is recorded for delivery to its executor, marked as Main's`);
          return text(`ticket ${shown} reopens with your note; its executor receives it, marked as Main's`);
        } catch (error) {
          return failure(error);
        }
      }
      const ref = args.triggerRef;
      if (ref === undefined) return text("invalid_input: deliver needs either triggerRef (a person's message to hand over) or mainNote (your own message to the ticket)", true);
      const parsed = await triggerRefIn(runtime, ref);
      if (!parsed) return text(`invalid_input: triggerRef must look like ${TRIGGER_REF_SHAPE}`, true);
      const pointsAt = args.pointsAt === undefined ? undefined : await triggerRefIn(runtime, args.pointsAt);
      if (args.pointsAt !== undefined && !pointsAt) return text(`invalid_input: pointsAt must look like ${TRIGGER_REF_SHAPE}`, true);
      try {
        const result = await runtime.api.deliver({
          ticketId: idOf(args.ticketId),
          source: parsed.source,
          triggerId: parsed.triggerId,
          ...(args.attachThread === undefined ? {} : { attachThread: args.attachThread }),
          ...(args.answers === undefined ? {} : { answers: args.answers }),
          ...(args.context === undefined ? {} : { context: args.context }),
          ...(pointsAt === undefined ? {} : { pointsAt }),
        });
        const follows = result.attached ? "; this thread now follows the ticket" : "";
        const answered = result.answered === undefined ? "" : `; answered ${result.answered.join(", ")}`;
        const shown = await shownId(runtime, result.ticketId);
        if (result.result === "delivered") return text(`ticket ${shown} follow-up recorded for delivery${answered}${follows}`);
        return text(`ticket ${shown} resume recorded; it is open again${follows}`);
      } catch (error) {
        return triggerFailure(error, ref);
      }
    },
  });

  const replyTool = defineTool({
    name: "reply",
    description: readPrompt("tools/reply.md"),
    parameters: obj({
      threadKey: str({ description: "The thread key to answer in" }),
      text: opt(str({ description: "What to say for an ordinary message" })),
      questionRef: opt(str({ description: "Copy questionRef and threadKey from ask, omitting text. Core posts the recorded questions once." })),
      reportRef: opt(str({ description: "For a card with reportRef, copy its reference and threadKey. Core delivers the accepted Report verbatim." })),
    }),
    replay: "safe",
    async execute(args, api, context) {
      try {
        if (args.questionRef !== undefined && (args.reportRef !== undefined || args.text !== undefined)) return text("invalid_input: use questionRef alone with threadKey", true);
        if (args.text && parseCardMarker(args.text)) return text("invalid_input: use a card reference instead of a marker", true);
        const relays: ReportRelay[] = [];
        const refused = wrongThread(await api.commit((tx) => cardThreadsOf(tx, api.conversationId, relays, args.questionRef !== undefined), context), args.threadKey);
        if (refused !== undefined) return text(refused, true);
        const candidates = relays.filter(r => r.thread === args.threadKey);
        const relay = candidates.find(r => r.ref === args.reportRef);
        if (args.reportRef !== undefined && !relay) return text("invalid_input: reportRef must belong to a current Report and its destination thread", true);
        if (!relay && candidates.length) {
          const pending = await api.commit(async tx => {
            const refs: string[] = [];
            for (const candidate of candidates) {
              const receipt = await tx.doc(ReceiptDoc, replyMessageId(`relay:${candidate.ref}`), null);
              if (receipt.threadKey !== args.threadKey) refs.push(candidate.ref);
            }
            return refs;
          }, context);
          if (pending.length) return text(`invalid_input: relay the accepted Report with reportRef ${pending.join(" or ")}`, true);
        }
        const { receipt } = await runtimeOf().api.reply({
          threadKey: threadKey(args.threadKey),
          ...(args.questionRef !== undefined ? { questionRef: args.questionRef } : { text: relay?.text ?? args.text ?? "" }),
          // Per call, not per run: a run that answers twice (two threads of one card, two messages) must produce two
          // Receipts. `callId` is stable across a replay, so a rerun after a crash still lands on the same Receipt.
          idempotencyKey: args.questionRef !== undefined ? `relay:${args.questionRef}` : relay ? `relay:${relay.ref}` : `tool:${api.taskId}:${api.callId}`,
        });
        return text(`message ${receipt.messageId} is ${receipt.status}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const stopTool = defineTool({
    name: "stop_ticket",
    description: readPrompt("tools/stop_ticket.md"),
    parameters: obj({
      ticketId: str({ description: "The ticket the person asked to stop, as T-11, a legacy slug-id or its bare id" }),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        const result = await runtime.api.stop({ ticketId: idOf(args.ticketId) });
        const shown = await shownId(runtime, result.ticketId);
        if (result.result === "stopped") return text(`ticket ${shown} stopped`);
        if (result.result === "already_stopped") return text(`ticket ${shown} already stopped`);
        return text(`ticket ${shown} already ended as ${result.status}; nothing to stop`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const limitSchema = opt(int({ minimum: 1, maximum: LIST_MAX_LIMIT, description: `How many tickets to list, 1 to ${LIST_MAX_LIMIT}; default 10` }));
  const cursorSchema = opt(str({ description: "The cursor after next: of the previous answer, to continue the list" }));

  // One tool for both questions Main asks about Tickets: "what is there" (no ticketId: list or search) and "what is this one
  // doing" (a ticketId: the detail with its live activity). Two tools made Main pick between them; one does not.
  const readTicketsTool = defineTool({
    name: "read_tickets",
    description: readPrompt("tools/read_tickets.md"),
    parameters: obj({
      ticketId: opt(str({ description: "One ticket to read in detail: T-11, the legacy slug-id a card showed, or its bare id. The other arguments are then ignored" })),
      text: opt(str({ description: "Words to look for in the ticket's title, brief, latest report, outcome and questions" })),
      threadKey: opt(str({ description: "A thread key the ticket is subscribed to" })),
      status: opt(arr(oneOf(TICKET_STATUSES), { description: "Only tickets with one of these statuses" })),
      limit: limitSchema,
      cursor: cursorSchema,
    }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        if (args.ticketId !== undefined && args.ticketId.trim() !== "") {
          const view = await runtime.api.read({ kind: "ticket", ticketId: idOf(args.ticketId.trim()), activity: true });
          if (view === undefined) return text(`unknown_ticket: no Ticket ${args.ticketId}`, true);
          return text(formatTicket(view, runtime.now(), runtime.timeZone));
        }
        return text(formatPage(await runtime.api.read(listQuery(args)), runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const readHealthTool = defineTool({
    name: "read_health",
    description: readPrompt("tools/read_health.md"),
    parameters: obj({}),
    replay: "safe",
    async execute() {
      try {
        const runtime = runtimeOf();
        return text(formatHealth(await runtime.api.read({ kind: "health" }), runtime.now(), runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  // Main-only, unlike the read tools both roles share: an Executor's conversation keeps its own entries and no tool of its
  // own reads them, and only Main holds the entry id a reply line names. Ids are global to the instance, so an id from a
  // Ticket's Executor conversation is absent here; the refusal says where ids come from rather than claiming it was never
  // written.
  const readEntryTool = defineTool({
    name: "read_entry",
    description: readPrompt("tools/read_entry.md"),
    parameters: obj({
      entryId: int({ minimum: 1, description: "A conversation entry id, as a trigger card's in reply to: line names it" }),
      around: opt(int({ minimum: 0, maximum: ENTRY_WINDOW_MAX, description: `How many entries on each side of it to show too, 0 to ${ENTRY_WINDOW_MAX}; default 0` })),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        const window = await readEntryWindow(runtime, "main", args.entryId, args.around ?? 0);
        if (!window.found) {
          return text(`unknown_entry: no entry ${args.entryId} in Main's own conversation (an id from a Ticket's Executor conversation, or a platform message id, is not one)`, true);
        }
        return text(formatEntryWindow(window, args.entryId, runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  // #306: Main's questions to the person are records with ids, not prose. One call opens one or more of them (each a
  // record of its own), records the answer a person gave in prose, or withdraws one Main no longer needs. Main-only: a
  // Ticket's Executor asks through its Report's interview.
  const askTool = defineTool({
    name: "ask",
    description: readPrompt("tools/ask.md"),
    parameters: obj({
      threadKey: opt(str({ description: "The originating thread for these questions, required if this run has several destinations." })),
      context: opt(questionContextSchema),
      questions: opt(
        arr(interviewQuestionSchema, {
          minItems: 1,
          maxItems: MAX_OPEN_QUESTIONS,
          description:
            "Questions to record for the person, each its own record and id. One question is text with an optional input hint, or a choice of 2–5 options (key, label, predicted result, one recommended, distinct pros and cons). Supply question/1 context with questions",
        }),
      ),
      withdraw: opt(arr(str(), { description: "Ids of your open questions you no longer need answered (m1, m2)" })),
      answered: opt(arr(str(), { description: "Ids of open questions the person clearly answered in prose. Card answers are already closed" })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      try {
        const actions = [args.questions, args.withdraw, args.answered].filter((value) => value !== undefined).length;
        if (actions === 0) return text("invalid_input: ask needs questions (to ask), withdraw (ids you no longer need answered) or answered (ids the person answered in prose)", true);
        if (actions > 1) return text("invalid_input: ask takes one of questions, withdraw or answered per call, never two together", true);
        if (args.questions !== undefined) {
          const result = await askMainQuestions(runtime, { ...(args.context && { context: args.context }), questions: args.questions as Parameters<typeof askMainQuestions>[1]["questions"] }, `${api.taskId}:${api.callId}`, args.threadKey);
          const route = result.thread && result.asked.length
            ? `reply with questionRef=main:ask:${result.ids.at(-1)?.slice(1)} threadKey=${result.thread} and no text. Do not repeat the questions.`
            : "The Console displays the recorded card. Do not repeat the questions.";
          if (result.replayed) return text(`already asked: ${result.ids.join(", ")}; nothing new was recorded\nnext: ${route}`);
          const blocking = result.asked.filter(item => item.blocking).map(item => item.id);
          return text(
            `asked ${result.asked.length} question${result.asked.length === 1 ? "" : "s"}: ${result.ids.join(", ")}${blocking.length ? ` (blocking: ${blocking.join(", ")})` : ""}\nnext: ${route} Only mark a question answered when the person clearly answered it. Ask for clarification if the target is unclear.`,
          );
        }
        if (args.context) return text("invalid_input: context goes with questions only", true);
        const ids = args.withdraw ?? args.answered ?? [];
        if (ids.length === 0) return text("invalid_input: give at least one question id", true);
        const { closed, missing } = await closeMainQuestions(runtime, ids, args.withdraw === undefined ? "answer" : "withdrawn");
        const done = args.withdraw === undefined ? "recorded the person's answer to" : "withdrew";
        const did = closed.length === 0 ? "nothing closed" : `${done} ${closed.map((item) => item.id).join(", ")}`;
        return text(`${did}${missing.length === 0 ? "" : `; not open: ${missing.join(", ")}`}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  // #306: the one list of what is waiting on the person, Main's questions and the Tickets' open ones together, oldest
  // first — what Main answers "what is waiting on me" from instead of rebuilding it out of its context.
  const readWaitingTool = defineTool({
    name: "read_waiting",
    description: readPrompt("tools/read_waiting.md"),
    parameters: obj({}),
    replay: "safe",
    async execute() {
      try {
        const runtime = runtimeOf();
        return text(formatWaiting(await runtime.api.read({ kind: "waiting" }), runtime.now(), runtime.timeZone));
      } catch (error) {
        return failure(error);
      }
    },
  });

  // #693: durable pending decisions and explicit scoped approvals, linked to Main's questions. A pending request is never
  // an approval; an approval comes from a person's explicit message and is checked against its scope before use, then
  // marked used or revoked. One action per call, like ask.
  const decisionScopeSchema = obj({
    kind: str({ minLength: 1, maxLength: 80, description: "The action kind, a short stable word such as merge, back-merge, restart, deploy or release; compared case-insensitively at use" }),
    target: str({ minLength: 1, maxLength: 200, description: "The exact target the action may touch, such as \"PR #742\", \"host\" or \"plan #693\". Use \"*\" only when the person explicitly approved every target for this action; never infer it" }),
    into: opt(str({ minLength: 1, maxLength: 80, description: "Destination or qualifier when it matters, such as dev; the use must name the same one" })),
  });
  const decideTool = defineTool({
    name: "decide",
    description: readPrompt("tools/decide.md"),
    parameters: obj({
      request: opt(obj({
        scope: decisionScopeSchema,
        resultingAction: str({ minLength: 1, maxLength: 1000, description: "The resulting action Main will take if the person approves; recorded with the request" }),
        grant: opt(arr(str(), { minItems: 1, maxItems: 5, description: "Only keys of options explicitly granting this exact one-shot action. Bind before sending the question." })),
        questionId: opt(str({ description: "The open Main question id (m1, m2) asking this decision; links the pending request to the question record" })),
        triggerRef: opt(str({ description: `A received message's triggerRef, ${TRIGGER_REF_SHAPE}; use instead of questionId when the request came from a Ticket Report or message` })),
        ticketId: opt(str({ description: "A Ticket id the decision concerns, as T-11 or its bare id; use instead of questionId or triggerRef when it came from a Report" })),
        reportSeq: opt(int({ minimum: 1, description: "With ticketId: the Report's seq that raised it" })),
      })),
      approve: opt(obj({
        scope: decisionScopeSchema,
        resultingAction: str({ minLength: 1, maxLength: 1000, description: "The resulting action the person approved" }),
        triggerRef: str({ description: `The triggerRef of the person's message that explicitly granted this approval, ${TRIGGER_REF_SHAPE}` }),
        quote: str({ minLength: 1, maxLength: 500, description: "The exact words from that message that grant the approval, copied verbatim; an unrelated or ambiguous message is refused" }),
        questionId: opt(str({ description: "The Main question id (m1, m2) the message answered when this approves its pending decision" })),
        decisionId: opt(str({ description: "The pending decision id (d1, d2) this approval resolves; its scope must match exactly" })),
        standing: opt(bool({ description: "True only for a standing scope the person approved, such as continuous merges under one plan; otherwise one use consumes the approval" })),
      })),
      deny: opt(obj({
        decisionId: str({ description: "The pending decision id (d1, d2) the person denied" }),
        triggerRef: str({ description: `The triggerRef of the person's message that denied it, ${TRIGGER_REF_SHAPE}` }),
        quote: str({ minLength: 1, maxLength: 500, description: "The exact words from that message that deny it, copied verbatim" }),
      })),
      use: opt(obj({
        id: str({ description: "The active approval id (a1, a2) to check and consume" }),
        scope: decisionScopeSchema,
        resultingAction: str({ minLength: 1, maxLength: 1000, description: "The action being performed now; refused unless the approval's scope covers it exactly" }),
      })),
      revoke: opt(obj({
        id: str({ description: "The active approval id (a1, a2) to revoke" }),
        reason: str({ minLength: 1, maxLength: 500, description: "Why the scope ended or the person rescinded it" }),
      })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      try {
        const actions = [args.request, args.approve, args.deny, args.use, args.revoke].filter((value) => value !== undefined).length;
        if (actions !== 1) return text("invalid_input: decide takes exactly one of request, approve, deny, use or revoke", true);
        const key = `${api.taskId}:${api.callId}`;
        if (args.request !== undefined) {
          const result = await requestDecision(runtime, {
            scope: args.request.scope,
            resultingAction: args.request.resultingAction,
            ...(args.request.grant === undefined ? {} : { grant: args.request.grant }),
            ...(args.request.questionId === undefined ? {} : { questionId: args.request.questionId }),
            ...(args.request.triggerRef === undefined ? {} : { triggerRef: args.request.triggerRef }),
            ...(args.request.ticketId === undefined ? {} : { ticketId: args.request.ticketId }),
            ...(args.request.reportSeq === undefined ? {} : { reportSeq: args.request.reportSeq }),
          }, key);
          const item = result.decision;
          const label = `${item.id} ${item.state}`;
          const source = decisionSourceText(item.source);
          if (result.replayed) return text(`already recorded: pending decision ${label}; nothing new was recorded`);
          return text(
            `recorded pending decision ${label}: scope ${decisionScopeText(item.scope)}; resulting action ${item.resultingAction}; source ${source}${item.questionId === undefined ? "" : `; question ${item.questionId}`}\nnext: a pending request is not an approval. ${item.grant ? `Only a delivered selection of ${item.grant.join(", ")} can approve it. Check read_decisions before use.` : "When the person explicitly grants it, call decide approve with that message's triggerRef and quote; when they deny it, call decide deny."}`,
          );
        }
        if (args.approve !== undefined) {
          const result = await approveDecision(runtime, {
            scope: args.approve.scope,
            resultingAction: args.approve.resultingAction,
            triggerRef: args.approve.triggerRef,
            quote: args.approve.quote,
            ...(args.approve.questionId === undefined ? {} : { questionId: args.approve.questionId }),
            ...(args.approve.decisionId === undefined ? {} : { decisionId: args.approve.decisionId }),
            ...(args.approve.standing === undefined ? {} : { standing: args.approve.standing }),
          }, key);
          const item = result.approval;
          if (result.replayed) return text(`already recorded: approval ${item.id} (${item.state}); nothing new was recorded`);
          return text(
            `recorded approval ${item.id} ${item.state}${item.standing === true ? " standing" : ""}: scope ${decisionScopeText(item.scope)}; resulting action ${item.resultingAction}; source ${decisionSourceText(item.source)}; quote ${JSON.stringify(item.quote)}${result.decision === undefined ? "" : `; decision ${result.decision.id} is approved`}\nnext: call decide use with this approval id, the same scope and the action you are performing before acting; unrelated work is refused.`,
          );
        }
        if (args.deny !== undefined) {
          const result = await denyDecision(runtime, { decisionId: args.deny.decisionId, triggerRef: args.deny.triggerRef, quote: args.deny.quote });
          if (result.already) return text(`decision ${result.decision.id} is already denied; nothing changed`);
          return text(`recorded denial of decision ${result.decision.id}; no approval was created and it covers no action`);
        }
        if (args.use !== undefined) {
          const result = await useApproval(runtime, { id: args.use.id, scope: args.use.scope, resultingAction: args.use.resultingAction });
          return result.used ? text(result.message) : text(result.message, true);
        }
        if (args.revoke !== undefined) {
          const result = await revokeApproval(runtime, { id: args.revoke.id, reason: args.revoke.reason });
          if (result.already) return text(`approval ${result.approval.id} is already revoked; nothing changed`);
          return text(
            `revoked approval ${result.approval.id}: ${result.approval.revokeReason}; it covers no action now${result.decision === undefined ? "" : `; decision ${result.decision.id} is revoked`}`,
          );
        }
        return text("invalid_input: decide takes exactly one of request, approve, deny, use or revoke", true);
      } catch (error) {
        return failure(error);
      }
    },
  });

  // #693: the durable decision ledger as Main reads it: pending requests and active approvals by default, or all history.
  const readDecisionsTool = defineTool({
    name: "read_decisions",
    description: readPrompt("tools/read_decisions.md"),
    parameters: obj({
      cursor: opt(str({ description: "Continue after the last record id from the previous page with the same all setting" })),
      all: opt(bool({ description: "Include the full ledger history too: used and revoked approvals, and approved, denied, withdrawn or revoked decisions" })),
    }),
    replay: "safe",
    async execute(args) {
      try {
        const runtime = runtimeOf();
        return text(formatDecisions(await readDecisions(runtime), runtime.now(), runtime.timeZone, args.all === true, args.cursor));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const reportTool = defineTool({
    name: "report",
    description: readPrompt("tools/report.md"),
    parameters: reportParameters,
    replay: "safe",
    prepareArguments(args) {
      // The harness validates the schema before execute; a stale picture shape needs guidance before its generic union
      // error, in every slot a picture can sit in.
      if (isRecord(args)) {
        refuseOldPictureShape(args.picture);
        if (Array.isArray(args.body)) for (const block of args.body) if (isRecord(block)) refuseOldPictureShape(block.picture);
        if (isRecord(args.parts)) {
          refuseOldPictureShape(args.parts.picture);
          if (isRecord(args.parts.next)) refuseOldPicturePreviews(args.parts.next.options);
        }
        if (isRecord(args.interview) && Array.isArray(args.interview.questions)) {
          for (const question of args.interview.questions) if (isRecord(question)) refuseOldPicturePreviews(question.options);
        }
      }
      // The harness would report only the offending field; the refusal names the allowed block and contract shapes so
      // the model can build the next call from it. Valid arguments pass through unchanged for the harness to coerce.
      const checked = reportValidator.parse(args);
      if (!checked.ok) throw new CoreError("invalid_input", reportArgsRefusal(checked.errors));
      return args as Static<typeof reportParameters>;
    },
    async execute(args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        // The schema types the chart union loosely; this check gives the core the exact blocks and parts the API expects
        // and refuses the same semantic mistakes at the tool boundary, where the model can see the reason.
        const picture = args.picture === undefined ? undefined : checkReportPicture(args.picture);
        const body = args.body === undefined ? undefined : checkReportBody(args.body);
        const parts = args.parts === undefined ? undefined : checkReportParts(args.parts, picture);
        const interview = args.interview === undefined ? undefined : checkInterviewInput(args.interview);
        if (await requiresReport(runtime, ticketId)) {
          if (args.parts || args.picture) throw new CoreError("invalid_input", `report: use ordered body blocks for new Reports: body blocks are ${REPORT_BODY_SHAPES}; parts and picture are refused on completion/1`);
          if (args.state === "progress" && !args.context && !args.withdraw?.length) {
            if (args.evidence === undefined) throw new CoreError("invalid_input", "report: a progress Report without a question needs evidence with the verbatim observed output or a quoted record, not an assertion or link");
            checkObservation("evidence", args.evidence);
          }
          if (["ready", "failed", "dropped"].includes(args.state) && !args.completion) {
            throw new CoreError("invalid_input", `report: completion/1 required on ready, failed and dropped; send completion: ${COMPLETION_SHAPE}. kind failed or dropped needs state failed or dropped, every other kind needs state ready; implementation and design also need preview, and design needs options, recommendation and steps.`);
          }
          if ((args.state === "blocked" || args.question || interview) && !args.context) {
            throw new CoreError("invalid_input", "report: question/1 context required for a question, interview or blocked Report; send context: {version:\"question/1\", goal, progress, issue, evidence, recommendation} with goal, progress, issue, evidence and recommendation each its own detail, not just the question");
          }
          if (args.context) checkObservation("context.evidence", args.context.evidence);
        }
        const result = await runtime.api.report({
          ticketId,
          ...(args.completion ? { completion: args.completion } : {}),
          ...(args.work ? { work: args.work } : {}),
          state: args.state,
          text: args.text,
          ...(args.evidence === undefined ? {} : { evidence: args.evidence }),
          ...(body === undefined ? {} : { body }),
          ...(parts === undefined ? {} : { parts }),
          ...(picture === undefined ? {} : { picture }),
          ...(interview === undefined ? {} : { interview }),
          ...(args.context === undefined ? {} : { context: args.context }),
          ...(args.question === undefined ? {} : { question: args.question }),
          ...(args.blocking === undefined ? {} : { blocking: args.blocking }),
          ...(args.withdraw === undefined ? {} : { withdraw: args.withdraw }),
        });
        // The ticket's done-when check measured this report and refused it: nothing was recorded, and the command's own
        // output is the whole of what the session needs to fix it in this same run.
        if (result.result === "refused") return text(doneCheckRefusalText(result.check), true);
        const view = await runtime.api.read({ kind: "ticket", ticketId });
        const tail =
          view === undefined
            ? ""
            : `; status ${view.status}${
                view.questions.length === 0
                  ? ""
                  : `; open questions: ${view.questions.map((item) => `${item.id} (${item.blocking ? "blocking" : "non-blocking"}) ${JSON.stringify(item.text)}`).join("; ")}`
              }`;
        const interval = args.state === "progress" && result.nextProgressAt !== undefined ? `; next progress allowed in ${Math.max(1, Math.ceil((result.nextProgressAt - runtime.now()) / 1000))} s` : "";
        const ignored =
          result.result !== "ignored"
            ? ""
            : result.identical === true
              ? "identical to the last accepted Report; nothing was recorded or relayed; do not send it again; "
              : result.stage === "completed" || result.stage === "dropped"
                ? "the period's result is already recorded; "
                : result.stage === "stopped"
                  ? "the Ticket was stopped; "
                  : "the period cannot record a Report right now; ";
        return text(`report ${result.result}; ${ignored}the ticket is ${result.stage}${interval}${tail}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const progressTool = defineTool({
    name: "progress",
    description: readPrompt("tools/progress.md"),
    parameters: progressParameters,
    replay: "safe",
    prepareArguments(args) {
      if (isRecord(args)) {
        const checked = progressValidator.parse(args);
        if (!checked.ok) throw new CoreError("invalid_input", progressArgsRefusal(checked.errors));
      }
      return args as Static<typeof progressParameters>;
    },
    async execute(args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        if (await requiresReport(runtime, ticketId)) {
          if (args.evidence === undefined) throw new CoreError("invalid_input", "progress: evidence is required with the verbatim observed output or a quoted record, not an assertion or link");
          checkObservation("evidence", args.evidence);
        }
        const result = await runtime.api.progress({
          ticketId,
          ...(args.work ? { work: args.work } : {}),
          ...(args.evidence ? { evidence: args.evidence } : {}),
          text: args.text,
        });
        const seconds = (at: number) => Math.max(1, Math.ceil((at - runtime.now()) / 1000));
        if (result.result === "relayed") return text(`progress report relayed to Main; next progress allowed in ${seconds(result.nextProgressAt)} s. Keep working and collect meaningful changes for the next one, never report just because a step or time passed`);
        if (result.result === "repeat") return text(`progress report ignored: identical to the last progress report; nothing was recorded or relayed; do not send it again${result.nextProgressAt === undefined ? "" : `; next progress allowed in ${seconds(result.nextProgressAt)} s`}`);
        if (result.result === "capped") return text(`progress report ignored: this period already sent ${result.cap} of them; nothing was recorded or relayed; questions and outcome reports remain available`);
        return text("progress report ignored: the ticket ended or its stop was decided; nothing was recorded or relayed");
      } catch (error) {
        return failure(error);
      }
    },
  });

  // #694: the fresh overlap check an Executor asks for just before it merges its branch: the files this Ticket changes
  // that another open Ticket or open pull request changes too. It warns and reports, and it never refuses a merge.
  const checkOverlapTool = defineTool({
    name: "check_overlap",
    description: readPrompt("tools/check_overlap.md"),
    parameters: obj({}),
    replay: "safe",
    async execute(_args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        return text(await overlapCheck(runtime, ticketId));
      } catch (error) {
        return failure(error);
      }
    },
  });

  const shellJobOpenTool = defineTool({
    name: SHELL_JOB_OPEN,
    description: "Records a shell command that is already running as a background job owned by Main, or by the Ticket of the calling Executor.",
    parameters: obj({
      command: str({ description: "The command the process is running" }),
      pid: int({ description: "The process group leader's pid" }),
      startedAt: str({ description: "`ps -o lstart=` of the pid, which rules out a reused pid later" }),
      out: str({ description: "Path of the file the command's output goes to" }),
      exit: str({ description: "Path of the file the command's exit code is written to" }),
      startedAtMs: int({ description: "When the command started, milliseconds since the Unix epoch" }),
    }),
    callers: ["tools"],
    structuredOutputSchema: obj({ jobId: str() }),
    async execute(args, api, context) {
      const runtime = runtimeOf();
      const job = { pid: args.pid, startedAt: args.startedAt, out: args.out, exit: args.exit };
      if (!(await isJobGroupLeader(job))) return text(`Refused: pid ${args.pid} is not a running process group the shell runner started.`, true);
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      // Adopt the process and its restart-safe observer atomically, or the runner still owns cleanup. The observer belongs
      // to Main's conversation in either role: it outlives any one Executor run, and its end is the core's to announce.
      const jobId = await api.commit(async (tx) => {
        const id = await openJobIn(tx, {
          command: args.command,
          process: job,
          owner: ticketId === undefined ? { kind: "main" } : { kind: "ticket", ticketId },
          origin: ticketId === undefined ? await originOf(tx, api.conversationId) : { kind: "none" },
          startedAtMs: args.startedAtMs,
        });
        await tx.createTask(tasks.Job, { jobId: id }, { ownership: { kind: "conversation" }, conversationId: runtime.root.id, background: true, abandonOnRestart: false });
        return id;
      }, context);
      return { output: [{ type: "text", text: jobId }], structuredOutput: { jobId } };
    },
  });

  return {
    main: defineExtension({
      name: CORE_EXTENSION_NAMES.main,
      tools: [createTicketTool, deliverTool, replyTool, stopTool, readTicketsTool, readHealthTool, readEntryTool, askTool, readWaitingTool, decideTool, readDecisionsTool, shellJobOpenTool],
      sections: toolSections("main"),
      tasks: [tasks.Ticket, tasks.Job, tasks.Opening], hooks: [createCompactionNoticeHook(runtimeOf), createRequestLabelHook(runtimeOf), toolErrorHook(), relayOverflowHook()],
    }),
    // Progress and outcome/question Reports share the Report relay.
    executor: defineExtension({ name: CORE_EXTENSION_NAMES.executor, tools: [reportTool, progressTool, checkOverlapTool, shellJobOpenTool], tasks: [EndExecutorRound],
      hooks: [createCompactionNoticeHook(runtimeOf), createRequestLabelHook(runtimeOf), toolErrorHook(), relayOverflowHook(), endExecutorRound(runtimeOf)] }),
  };
}
