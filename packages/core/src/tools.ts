import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { createCompactionNoticeHook } from "./compaction-notice.ts";
import { createRequestLabelHook } from "./request-labels.ts";
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { CORE_EXTENSION_NAMES, threadKey } from "@pivot/extension-api";
import type { CreateTicketResult, PlanOrigin, PlanValue } from "./api.ts";
import type { SourceInstance } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { ThreadDoc, TicketRecordDoc, TriggerDoc, threadChannelOf } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { JobTask } from "./job-task.ts";
import type { JobOrigin } from "./docs.ts";
import { randomUUID } from "node:crypto";
import { isJobGroupLeader, openJobIn } from "./jobs.ts";
import { parseTriggerRef, threadDocKeyOf, triggerKeyOf } from "./ids.ts";
import { resolveLegacyExtension } from "./migrate-identity.ts";
import { createdText, titleOf } from "./messages.ts";
import { planSummary, samePlan, validatePlan } from "./plan.ts";
import { writeStandalonePlan, writeTicketCard } from "./plan-approval.ts";
import { ticketIdFrom } from "./slug.ts";
import type { Runtime } from "./runtime-context.ts";
import { LIST_MAX_LIMIT, LIVE_STATUSES, TICKET_STATUSES } from "./search.ts";
import { NOTE_MAX } from "./progress.ts";
import { EndExecutorRound, endExecutorRound } from "./executor-round.ts";
import type { createTicketTasks } from "./ticket-task.ts";
import { inputOf } from "./ticket-lookup.ts";
import { formatHealth, formatPage, formatTicket } from "./view-text.ts";
import { readPrompt } from "./prompt-files.ts";
import { checkInterviewInput, interviewInputSchema } from "./interview-surface.ts";
import { checkReportPicture } from "./report-picture.ts";
import { reportPictureSchema } from "./report-picture-schema.ts";
import { reportPartsSchema } from "./report-parts-schema.ts";
import { checkReportParts } from "./report-surface.ts";
import { toolSections } from "./tool-sections.ts";
import { cardThreadsOf, wrongThread } from "./reply-threads.ts";

const REPORT_STATES = ["progress", "idle", "ready", "blocked", "failed", "dropped"] as const;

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

// The standalone plan's origin: the newest Trigger card in Main's own history (the request this write answers) plus the
// workspace Main named. Without a Trigger there is nothing to save, and the approval falls back to Main's memory.
async function planOriginOf(
  tx: Tx,
  conversationId: Parameters<Tx["latestEntryId"]>[0],
  workspace: { readonly path: string; readonly branch?: string; readonly base?: string } | undefined,
  explicit?: { readonly ref: string; readonly parsed: { readonly source: SourceInstance; readonly triggerId: string } },
): Promise<PlanOrigin | undefined> {
  if (explicit !== undefined) {
    // The request named explicitly: its own text is the brief, so a plan written later in the turn still binds to it.
    const trigger = await tx.doc(TriggerDoc, triggerKeyOf(explicit.parsed.source, explicit.parsed.triggerId), null);
    if (!trigger.received) throw new CoreError("invalid_input", `plan: no message ${JSON.stringify(explicit.ref)} was received; use the triggerRef shown on the trigger card`);
    return { triggerRef: explicit.ref, brief: trigger.text, threadKey: trigger.threadKeys[0] ?? "", ...(workspace === undefined ? {} : { workspace }) };
  }
  const origin = await originOf(tx, conversationId);
  if (origin.kind !== "trigger") return undefined;
  return { triggerRef: origin.triggerRef, brief: origin.text, threadKey: origin.threadKey, ...(workspace === undefined ? {} : { workspace }) };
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
  return failure(error);
}

// The boundary for ticket ids, both ways round (slug.ts). A tool takes either form, `ticketIdFrom` pulls out the bare key
// the core works with; a result names the Ticket as a person reads it, `<slug>-<ticketId>`, and falls back to the id it
// was given when no Ticket answers.
const idOf = (shown: string): string => ticketIdFrom(shown);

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
  return createdText(await shownId(runtime, result.ticketId), result.created, result.startThread, title, hasChannel, result.opening);
}

export function createCoreExtensions(runtimeOf: () => Runtime, tasks: ReturnType<typeof createTicketTasks> & { readonly Job: JobTask }) {
  const createTicketTool = defineTool({
    name: "create_ticket",
    description: readPrompt("tools/create_ticket.md"),
    parameters: obj({
      triggerRef: str({ description: `The triggerRef shown on the message, ${TRIGGER_REF_SHAPE}` }),
      brief: str({ description: "What the Executor Session must do, complete enough to work from alone" }),
      planId: opt(str({ description: "The approved plan this Ticket opens from, from a plan result; the brief must be about its goal" })),
      title: opt(str({ description: "Short name for the ticket thread and for the person; write it in the person's own language" })),
      slug: opt(str({ description: "The same name in English, two keywords, when the title is not English" })),
      index: opt(int({ minimum: 0, description: "Separates several tickets from one message; default 0" })),
      executor: opt(str({ description: "The id of the Executor to run it on, from the executors line of the trigger card; omit for the default" })),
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
      const parsed = parseTriggerRef(args.triggerRef, (name) => resolveLegacyExtension(name, runtime.options.migrateIdentity ?? {}));
      if (!parsed) return text(`invalid_input: triggerRef must look like ${TRIGGER_REF_SHAPE}`, true);
      try {
        const result = await runtime.api.createTicket({
          source: parsed.source,
          triggerId: parsed.triggerId,
          brief: args.brief,
          planId: args.planId,
          ...(args.title === undefined ? {} : { title: args.title }),
          ...(args.slug === undefined ? {} : { slug: args.slug }),
          ...(args.index === undefined ? {} : { index: args.index }),
          ...(args.executor === undefined ? {} : { executor: args.executor }),
          ...(args.workspace === undefined ? {} : { workspace: args.workspace }),
        });
        return text(await ticketOpeningResult(runtime, result, args.title?.trim() || titleOf(args.brief)));
      } catch (error) {
        return triggerFailure(error, args.triggerRef);
      }
    },
  });

  const deliverTool = defineTool({
    name: "deliver",
    description: readPrompt("tools/deliver.md"),
    parameters: obj({
      triggerRef: str({ description: `The triggerRef of the message to hand over, ${TRIGGER_REF_SHAPE}` }),
      ticketId: str({ description: "One of the candidate tickets shown with that message, as slug-id or its bare id" }),
      attachThread: opt(bool({ description: "Also follow the message's thread with this ticket; default false" })),
      answers: opt(
        arr(str(), {
          description:
            "Ids of the ticket's open questions this message answers, as listed on the candidate card. Only when the message plainly answers them; never guess. Omit for an ordinary follow-up.",
        }),
      ),
      context: opt(str({ description: "Your own reading of the message in a few sentences: what it points back at and what the person wants. Shown to the executor as your interpretation, after the person's words" })),
      pointsAt: opt(str({ description: `The triggerRef of an earlier message this one points back at, ${TRIGGER_REF_SHAPE}; its text is quoted to the executor` })),
    }),
    replay: "safe",
    async execute(args) {
      const runtime = runtimeOf();
      const parsed = parseTriggerRef(args.triggerRef, (name) => resolveLegacyExtension(name, runtime.options.migrateIdentity ?? {}));
      if (!parsed) return text(`invalid_input: triggerRef must look like ${TRIGGER_REF_SHAPE}`, true);
      const pointsAt = args.pointsAt === undefined ? undefined : parseTriggerRef(args.pointsAt, (name) => resolveLegacyExtension(name, runtime.options.migrateIdentity ?? {}));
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
        return triggerFailure(error, args.triggerRef);
      }
    },
  });

  const replyTool = defineTool({
    name: "reply",
    description: readPrompt("tools/reply.md"),
    parameters: obj({
      threadKey: str({ description: "The thread key to answer in" }),
      text: str({ description: "What to say" }),
    }),
    replay: "safe",
    async execute(args, api, context) {
      try {
        const refused = wrongThread(await api.commit((tx) => cardThreadsOf(tx, api.conversationId), context), args.threadKey);
        if (refused !== undefined) return text(refused, true);
        const { receipt } = await runtimeOf().api.reply({
          threadKey: threadKey(args.threadKey),
          text: args.text,
          // Per call, not per run: a run that answers twice (two threads of one card, two messages) must produce two
          // Receipts. `callId` is stable across a replay, so a rerun after a crash still lands on the same Receipt.
          idempotencyKey: `tool:${api.taskId}:${api.callId}`,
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
      ticketId: str({ description: "The ticket the person asked to stop, as slug-id or its bare id" }),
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

  // The plan card (`plan.ts`): Main writes a standalone plan before any Ticket exists and names it in create_ticket; an
  // Executor may propose a change to its own Ticket's card, and a weakening change waits for a person in every mode.
  const planTool = defineTool({
    name: "plan",
    description: readPrompt("tools/plan.md"),
    parameters: obj({
      planId: opt(str({ description: "The plan to revise, from an earlier plan result; omit to write a new plan" })),
      ticketId: opt(str({ description: "Main only: the Ticket whose card this revision writes, attaching a plan to a running Ticket; an Executor proposes to Main instead" })),
      rev: opt(int({ minimum: 0, description: "The plan.rev of the card you are replacing, from an earlier result; omit on the first write and on a write that changes nothing" })),
      state: opt(oneOf(["draft", "proposed"] as const, { description: "draft saves without proposing; proposed (default) puts the card up for approval" })),
      title: str({ description: "What the plan is about, in the person's language; the Ticket created from it inherits it" }),
      goal: str({ description: "The brief as one sentence the work can be judged against" }),
      inputs: arr(str(), { description: "What the plan starts from: the brief, the files, the data" }),
      deliverables: arr(
        obj({
          path: str({ description: "Where the work appears, relative to the ticket's working directory" }),
          kind: oneOf(["file", "dir"] as const),
          mustExist: opt(bool({ description: "Whether completion requires the path to exist; default true" })),
        }),
        { description: "What the work produces; at least one" },
      ),
      stop: str({ description: "When the work is done, and what must not be done" }),
      criteria: arr(
        obj({
          id: str({ description: "Short unique id (C1, C2, ...)" }),
          statement: str({ description: "The acceptance criterion in one sentence a person can check" }),
          kind: oneOf(["command", "artifact", "owner"] as const, { description: "Who judges it: the core runs a command, the core checks an artifact, or Main judges evidence" }),
          check: obj({
            cmd: opt(arr(str(), { description: "command: argv, run as given (no shell)" })),
            expect: opt(int({ description: "command: the exit code that passes; default 0" })),
            pattern: opt(str({ description: "command: text the output must contain" })),
            path: opt(str({ description: "artifact: a path inside the working directory; give this or pr" })),
            sha256: opt(str({ description: "artifact: the file's hash, 64 hexadecimal characters; needs path" })),
            pr: opt(int({ minimum: 1, description: "artifact: a pull request number that must be open; give this or path" })),
            evidence: opt(str({ description: "owner: the evidence that must be attached to judge it" })),
          }),
          required: opt(bool({ description: "Whether completion needs it; default true" })),
        }),
        { description: "How completion is judged; at least one" },
      ),
      nonGoals: opt(arr(str(), { description: "What this plan deliberately leaves out" })),
      assumptions: opt(arr(str(), { description: "What you could not confirm" })),
      risks: opt(arr(str(), { description: "What could go wrong or cannot be undone" })),
      verification: opt(arr(obj({ cmd: arr(str(), { description: "argv, run as given" }), expect: opt(int({ description: "The exit code that passes; default 0" })) }), { description: "Commands to run besides the criteria" })),
      triggerRef: opt(str({ description: `Standalone plans: the triggerRef of the request this plan answers, ${TRIGGER_REF_SHAPE}; the core saves its text as the Ticket's brief. Omit to use the newest message in this conversation` })),
      workspace: opt(
        obj({
          path: str({ description: "Standalone plans: the absolute path of the git repository the Ticket will work in, from evidence in the request" }),
          branch: opt(str({ description: "The new branch of the Ticket's worktree; default pivot/<slug>-<id>" })),
          base: opt(str({ description: "The commit or ref the branch starts from; default the remote's default branch" })),
        }),
      ),
    }),
    async execute(args, api, context) {
      const runtime = runtimeOf();
      const own = await runtime.ticketOfConversation(api.conversationId);
      const approval = runtime.options.planApproval ?? "on";
      try {
        if (own !== undefined) {
          // An Executor never writes the contract. Its change is a proposal to Main: the card it would write, recorded beside
          // the effective card and named in a message Main reads. Main decides whether to write that revision; a weakening
          // one still needs a person before it applies.
          const result = await runtime.lock(own, async () => {
            await runtime.failpoint("plan.before-commit");
            const committed = await api.commit(async (tx) => {
              const record = await tx.doc(TicketRecordDoc, own, null);
              if (record.ticketId === "" || record.latestTaskId === 0) throw new CoreError("unknown_ticket", `plan: no Ticket ${own}`);
              const task = await tx.task(record.latestTaskId as TaskId);
              const current = record.plan;
              if (current === undefined) throw new CoreError("invalid_input", "plan: this Ticket has no approved card");
              if (args.ticketId !== undefined && args.ticketId.trim() !== own) {
                throw new CoreError("invalid_input", "plan: an Executor proposes to its own Ticket; leave ticketId out");
              }
              const draft = validatePlan(args, task === undefined ? "" : inputOf(task).brief);
              // A repeated write, or a retried one whose first commit landed, stores nothing new.
              if (samePlan(current, draft, current.state, current.approval)) return { rev: current.rev, changed: false };
              const proposal = record.executorPlanProposal;
              if (proposal !== undefined && samePlan(proposal, draft, proposal.state, proposal.approval)) return { rev: proposal.rev, changed: false };
              const at = proposal?.rev ?? current.rev;
              if (args.rev !== undefined && args.rev !== at) throw new CoreError("invalid_input", `plan: the card is at rev ${at}; pass rev ${at} to replace it`);
              const rev = at + 1;
              const card: PlanValue = { ...draft, rev, state: "proposed", approval };
              record.executorPlanProposal = card;
              // An input, not a write: this message arrives from the Executor's conversation and must wake Main's.
              await runtime.root.admit(tx, {
                type: "input",
                content: proposalToMain(own, card),
                requestId: `plan-proposal:${own}:${rev}`,
                whenBusy: "followUp",
                onAbort: "keep",
              });
              return { rev, changed: true };
            }, context);
            await runtime.failpoint("plan.after-commit");
            return committed;
          });
          if (!result.changed) return text(`plan rev ${result.rev} unchanged; the card already says this`);
          return text(`plan rev ${result.rev} proposed to Main; the card stays at rev ${result.rev - 1} until Main writes the revision`);
        }
        if (args.ticketId !== undefined && args.ticketId.trim() !== "") {
          // Main attaching a plan to a Ticket that already runs, or revising its card: the one card-confirm path decides
          // whether the write applies, is proposed, and which held Resume the approved card now covers.
          const ticketId = ticketIdFrom(args.ticketId.trim());
          const result = await runtime.lock(ticketId, async () => {
            await runtime.failpoint("plan.before-commit");
            const committed = await api.commit(
              (tx) => writeTicketCard(runtime, tx, ticketId, { args, approval, at: runtime.now() }),
              context,
            );
            await runtime.failpoint("plan.after-commit");
            return committed;
          });
          if (!result.changed) return text(`plan rev ${result.rev} unchanged; the card already says this`);
          if (result.state === "approved") return text(`plan ${ticketId} rev ${result.rev} approved; the card is in force`);
          return text(
            `plan ${ticketId} rev ${result.rev} proposed; ${approval === "on" ? "approval is on" : "the change weakens the criteria, so a person"} must approve it before it applies`,
          );
        }
        // Main: a plan of its own, before any Ticket exists. The request it answers and the workspace it will need are
        // saved with the card, so the approval opens the Ticket from storage even after Main's context is gone.
        const planId = args.planId?.trim() || `plan-${randomUUID().slice(0, 12)}`;
        const named = args.triggerRef;
        const explicit = named === undefined ? undefined : parseTriggerRef(named, (name) => resolveLegacyExtension(name, runtime.options.migrateIdentity ?? {}));
        if (named !== undefined && explicit === undefined) return text(`invalid_input: triggerRef must look like ${TRIGGER_REF_SHAPE}`, true);
        const result = await runtime.lock(`plan:${planId}`, () =>
          api.commit(async (tx) => {
            const origin = await planOriginOf(tx, api.conversationId, args.workspace, named === undefined || explicit === undefined ? undefined : { ref: named, parsed: explicit });
            return writeStandalonePlan(tx, { planId, planIdGiven: args.planId !== undefined, args, approval, at: runtime.now(), ...(origin === undefined ? {} : { origin }) });
          }, context),
        );
        if (!result.changed) return text(`plan ${result.planId} rev ${result.rev} unchanged; the card already says this`);
        const state =
          result.state === "approved"
            ? "approved (approval is off)"
            : result.state === "draft"
              ? "saved as a draft"
              : "proposed; a person must approve it before create_ticket can open a ticket from it";
        return text(`plan ${result.planId} rev ${result.rev} ${state}; ${args.criteria.length} criteria`);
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
      ticketId: opt(str({ description: "One ticket to read in detail: the slug-id a card, a relay or a list showed, or its bare id. The other arguments are then ignored" })),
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

  const reportTool = defineTool({
    name: "report",
    description: readPrompt("tools/report.md"),
    parameters: obj({
      state: oneOf(REPORT_STATES, { description: "progress, idle, ready, blocked, failed or dropped" }),
      text: str({ description: "The summary a person reads" }),
      evidence: opt(str({ description: "On ready: what you checked (commands run, results)" })),
      parts: opt(reportPartsSchema),
      picture: opt(reportPictureSchema),
      question: opt(str({ description: "A question for a person. Work that does not need the answer continues" })),
      interview: opt(interviewInputSchema),
      blocking: opt(bool({ description: "With question: nothing more can happen until it is answered (implied by state blocked)" })),
      withdraw: opt(arr(str(), { description: "Ids of your open questions you no longer need answered" })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        // The schema types the chart union loosely; this check gives the core the exact ReportParts the API expects and
        // refuses the same semantic mistakes at the tool boundary, where the model can see the reason.
        const picture = args.picture === undefined ? undefined : checkReportPicture(args.picture);
        const parts = args.parts === undefined ? undefined : checkReportParts(args.parts, picture);
        const interview = args.interview === undefined ? undefined : checkInterviewInput(args.interview);
        const result = await runtime.api.report({
          ticketId,
          state: args.state,
          text: args.text,
          ...(args.evidence === undefined ? {} : { evidence: args.evidence }),
          ...(parts === undefined ? {} : { parts }),
          ...(picture === undefined ? {} : { picture }),
          ...(interview === undefined ? {} : { interview }),
          ...(args.question === undefined ? {} : { question: args.question }),
          ...(args.blocking === undefined ? {} : { blocking: args.blocking }),
          ...(args.withdraw === undefined ? {} : { withdraw: args.withdraw }),
        });
        if (result.result === "held") {
          const awaiting = result.awaiting.map((item) => `${item.id} (${item.text}) — ${item.evidence}`).join("; ");
          return text(
            `report held: the ticket waits for its owner to judge required criteria before the result is recorded — ${awaiting}. The person decides them on the plan card in the console; do not report ready again until they do`,
          );
        }
        if (result.result === "rejected") {
          // The plan's required checks did not pass: the period is still open, and this text is what the Executor acts on.
          const unmet = result.unmet.map((item) => `${item.id} (${item.text}): ${item.detail}`).join("; ");
          return text(
            result.retry === "escalated"
              ? `report rejected: the ticket is open in the Inbox (question ${result.question}) because the required criteria failed again: ${unmet}; wait for the person's answer before reporting ready again`
              : `report rejected: the ticket is still open and its result was not recorded; unmet required criteria: ${unmet}; fix the work and report ready again. If a criterion itself is wrong, say so in your report: the card belongs to its owner, and you cannot change it`,
          );
        }
        const view = await runtime.api.read({ kind: "ticket", ticketId });
        const tail =
          view === undefined
            ? ""
            : `; status ${view.status}${
                view.questions.length === 0
                  ? ""
                  : `; open questions: ${view.questions.map((item) => `${item.id} (${item.blocking ? "blocking" : "non-blocking"}) ${JSON.stringify(item.text)}`).join("; ")}`
              }`;
        return text(`report ${result.result}; ${result.result === "ignored" && (result.stage === "completed" || result.stage === "dropped") ? "the period's result is already recorded; " : ""}the ticket is ${result.stage}${tail}`);
      } catch (error) {
        return failure(error);
      }
    },
  });

  const progressTool = defineTool({
    name: "progress",
    description: readPrompt("tools/progress.md"),
    parameters: obj({
      step: str({ description: "What you are doing now, in a few words" }),
      detail: opt(str({ description: "The last command you ran, or what you found; optional" })),
      blocker: opt(str({ description: "What a long step is waiting on; optional" })),
      // The limit is declared here, in the tool's own signature, so the model writes within it: the schema travels to the
      // provider as JSON Schema, and progress.ts checks the same constant at the boundary. Nothing trims a note to fit.
      note: opt(str({ maxLength: NOTE_MAX, description: "News for the person, sent at once instead of as the next heartbeat; optional" })),
    }),
    replay: "safe",
    async execute(args, api) {
      const runtime = runtimeOf();
      const ticketId = await runtime.ticketOfConversation(api.conversationId);
      if (ticketId === undefined) return text("invalid_input: this conversation is not the Executor Session of a ticket", true);
      try {
        const result = await runtime.api.progress({
          ticketId,
          step: args.step,
          ...(args.detail === undefined ? {} : { detail: args.detail }),
          ...(args.blocker === undefined ? {} : { blocker: args.blocker }),
          ...(args.note === undefined ? {} : { note: args.note }),
        });
        if (result.result === "relayed") {
          if (args.note !== undefined) return text("note relayed; the Main Session passes it on in the ticket's thread in one or two sentences, and the ticket goes on");
          return text("progress relayed; Pivot posts it in the ticket's thread as one status line. That is a heartbeat: if the words change what the person should know or do, put them in note in the same call");
        }
        if (result.result === "repeat") return text("note not relayed: that is the note you sent last; keep working and add something new when there is something new");
        if (result.result === "capped") return text(`note not relayed: this ticket already sent its ${result.cap} notes; report when the step is done`);
        if (result.result === "ignored") return text("progress not relayed: the ticket ended or its stop was decided");
        const minutes = Math.max(1, Math.ceil(result.waitMs / 60_000));
        const why = result.reason === "unchanged" ? "that is the step the last heartbeat gave" : "a heartbeat or a note went out less than fifteen minutes ago";
        return text(`progress not relayed: ${why}; keep working and call it again in about ${minutes}m, or report when the step is done`);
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
      tools: [createTicketTool, deliverTool, replyTool, stopTool, planTool, readTicketsTool, readHealthTool, shellJobOpenTool],
      sections: toolSections("main"),
      tasks: [tasks.Ticket, tasks.Job, tasks.Opening], hooks: [createCompactionNoticeHook(runtimeOf), createRequestLabelHook(runtimeOf)],
    }),
    // Two tools, as before the note experiment: `progress` carries the news in its optional `note` field.
    executor: defineExtension({ name: CORE_EXTENSION_NAMES.executor, tools: [reportTool, progressTool, planTool, shellJobOpenTool], tasks: [EndExecutorRound],
      hooks: [createCompactionNoticeHook(runtimeOf), createRequestLabelHook(runtimeOf), endExecutorRound(runtimeOf)] }),
  };
}

// Main reads the Executor's proposal as one message: the card's goal and criteria, and how to accept it.
function proposalToMain(ticketId: string, card: PlanValue): string {
  return [
    `[plan proposal] ticket ${ticketId} rev ${card.rev}. The Executor proposes this card revision; the effective card is unchanged.`,
    planSummary(card),
    `Review it, then write the revision yourself with plan (ticketId ${ticketId}, rev ${card.rev - 1}); a revision that weakens the criteria needs a person's approval.`,
  ].join("\n");
}
