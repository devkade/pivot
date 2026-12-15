import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { AssignmentProgress, ExecutorContext, ExecutorInput, ExecutorRun, ProgressOutcome, Report, RunOutcome } from "@pivot/extension-api";
import type { ProgressResult } from "./api.ts";
import { createFileClaimStore } from "./claim-store.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc, TriggerDoc, type StoredReport } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { triggerRefOf } from "./ids.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, findTicketIn, isEnded } from "./ticket-lookup.ts";
import { reportSeqOf } from "./period.ts";
import type { TicketInput } from "./ticket-types.ts";

// The one shared root every Executor's Tickets work under (P7), the same one the built-in Executor's agentProfile
// already names (builtin-executor.ts). A core without a configured built-in Executor (only external entries) still
// needs somewhere real: a directory under the OS temp root, so every Executor still gets one.
export function workRootOf(rt: Runtime): string {
  return rt.options.builtinExecutor?.workRoot ?? join(tmpdir(), "pivot-tickets");
}

function progressOutcome(result: ProgressResult): ProgressOutcome {
  if (result.result === "relayed") return "relayed";
  if (result.result === "capped") return "throttled";
  return "ignored";
}

function assistantText(model: readonly { readonly role: string; readonly content?: unknown }[] | undefined): string | undefined {
  const parts: string[] = [];
  for (const message of model ?? []) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content as { type: string; text?: string }[]) {
      if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

// Records reportSeq at the first submission of this key. "ended": the Ticket already ended (nothing can be reported).
// "stopped": a stop was decided or the Ticket is Stopped; nothing is recorded and nothing may be submitted (S6, X-3).
async function recordSubmission(rt: Runtime, ticketId: string, key: string): Promise<"open" | "ended" | "stopped"> {
  return rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record) return "ended";
    if (isEnded(record)) return endedOf(record) === "stopped" ? "stopped" : "ended";
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    if (state.stopping === true) return "stopped";
    state.submissions ??= {};
    if (state.submissions[key] === undefined) state.submissions[key] = await reportSeqOf(tx, ticketId);
    return "open";
  }, CTX);
}

// The Report states that say something about how a run ended: everything except `progress`, which a session sends while it
// is still working. `idle` is one of them on purpose: a session that
// reports idle is deliberately waiting for a person, and a nudge would only force it to fail the Ticket.
const REPORTED_STATES: ReadonlySet<string> = new Set(["ready", "failed", "dropped", "blocked", "idle"]);

// A `progress` Report that asks the person a question also answers the run: the session handed a decision to a person and
// is waiting, the Ticket reads `attention`, and Main asks. Nudging it would only push the session to report `failed`
// before the person had a chance to answer (packages/e2e compaction K4 failed that way). A `progress` Report with no
// question still does not count.
function endsRun(report: StoredReport): boolean {
  if (REPORTED_STATES.has(report.state)) return true;
  return report.state === "progress" && (report.interview !== undefined || (typeof report.question === "string" && report.question.trim() !== ""));
}

// A Ticket that ended while the run was in flight has a retired document: it is complete, so the run reported.
//
// `reported` used to be "any Report since the submission", so a `report(state: progress)` counted as the run having done
// its job: a session that reported progress and was then cut off at `maxTurns` left the Ticket in `settle` with no run
// left, no nudge and no `failed` Report, and a restart could not revive it (ticket 4d1a98966bb7e16e). A progress Report
// is a progress report about the work, never a claim about the run's outcome, so only a Report in one of the states above
// answers a run. Durable keeps no per-run turn boundary (`pi.live.run` holds only the newest run), so "a Report that
// arrived after the run's last turn began" cannot be observed here; a run cut off at the turn limit is continued by the
// self-check instead (builtin-self-check.ts), which is the answer a cut-off run actually needs.
async function reportedSince(rt: Runtime, ticketId: string, key: string, openAtSubmit: boolean): Promise<boolean> {
  return rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return openAtSubmit;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    const first = state.submissions?.[key];
    const latest = state.latestReport;
    // The Ticket's counter, not the task's mirror: a Report this generation sends moves the record's count, and that is
    // what says whether a run has answered since its submission.
    return first !== undefined && (await reportSeqOf(tx, ticketId)) > first && latest !== null && endsRun(latest);
  }, CTX);
}

async function outcomeOf(
  rt: Runtime,
  ticketId: string,
  key: string,
  openAtSubmit: boolean,
  wait: () => Promise<{ status: string; reason?: string; detail?: unknown; answer?: unknown }>,
): Promise<RunOutcome> {
  try {
    const settled = await wait();
    const reported = await reportedSince(rt, ticketId, key, openAtSubmit);
    if (settled.status === "done") {
      const entry = await rt.harness.commit((tx) => tx.entry(settled.answer as never), CTX);
      const text = assistantText(entry?.model);
      return text === undefined ? { status: "answered", reported } : { status: "answered", reported, text };
    }
    // `reason` is for an `unanswered` run only: `aborted` is the status itself, and a run that never reached one has no
    // word for why.
    const reason = settled.reason === "aborted" ? undefined : settled.reason;
    // `detail` rides with a `model_error` only: it is the provider's error text, which the self-check classifies.
    const detail = reason === "model_error" && typeof settled.detail === "string" ? settled.detail : undefined;
    return {
      status: settled.reason === "aborted" ? "aborted" : "unanswered",
      reported,
      ...(reason === undefined ? {} : { reason }),
      ...(detail === undefined ? {} : { detail }),
    };
  } catch {
    return { status: "aborted", reported: false };
  }
}

export async function submitToExecutor(
  rt: Runtime,
  ticketId: string,
  lane: ConversationId,
  input: ExecutorInput,
  key: string,
  options?: { readonly whenBusy?: "steer" | "followUp" },
): Promise<ExecutorRun> {
  const conversation = await rt.harness.conversation(lane, CTX);
  if (!conversation) throw new CoreError("unavailable", "the Executor conversation does not exist");
  const recorded = await recordSubmission(rt, ticketId, key);
  if (recorded === "stopped") return { outcome: Promise.resolve({ status: "aborted", reported: false }) };
  const openAtSubmit = recorded === "open";
  // Every delivery the core hands over under `deliver:<ledger key>` names its ledger entry here, so the entry keeps the
  // submission it became (`deliver.ts` reads whether a job's end is still queued for the Executor's next boundary, #704).
  const deliveryKey = key.startsWith("deliver:") ? key.slice("deliver:".length) : undefined;
  const trigger = deliveryKey?.startsWith("trigger:") ? await rt.harness.snapshot(TriggerDoc, deliveryKey.slice("trigger:".length), CTX) : undefined;
  const jobId = deliveryKey?.startsWith("job:") ? deliveryKey.slice("job:".length) : undefined;
  // Main's own note (#692) named no Trigger: its ledger key is `main:<note key>`, and the delivery entry it leaves in
  // the Ticket's history says who sent it.
  const noteKey = deliveryKey?.startsWith("main:") ? deliveryKey.slice("main:".length) : undefined;
  // A job's end carries its kind, as Main's does: a shell call still running in the Executor's conversation lets a short
  // command finish in the call before the job's end takes the turn (`shell-runner.ts`, #696, #711).
  let entry: { readonly kind: string; readonly data: { readonly [key: string]: string } } | undefined;
  if (trigger !== undefined) entry = { kind: "pivot.delivery", data: { triggerRef: `${trigger.source.entry}:${trigger.triggerId}` } };
  else if (noteKey !== undefined) entry = { kind: "pivot.delivery", data: { mainNote: noteKey } };
  else if (jobId !== undefined) entry = { kind: "pivot.job", data: { jobId } };
  const requestId = `exec:${ticketId}:${key}`;
  const whenBusy = options?.whenBusy ?? "followUp";
  // #695: the submission records take their mode and the message they carry from the admission the core made.
  rt.observations.admitted(requestId, {
    whenBusy,
    ...(trigger === undefined ? {} : { trigger: triggerRefOf(trigger.source, trigger.triggerId) }),
  });
  const submission = await conversation.submit(
    { type: "input", content: input, ...(entry ? { entry } : {}), requestId, whenBusy },
    CTX,
  );
  if (deliveryKey) {
    await rt.harness.commit(async (tx) => {
      const record = await findTicketIn(tx, ticketId);
      if (!record) return;
      const state = await tx.doc(TicketStateDoc, record.id);
      const delivery = state.deliveries.find((item) => item.key === deliveryKey);
      if (delivery) delivery.submissionId = submission.id;
    }, CTX);
  }
  await rt.failpoint("exec.after-submit");
  return { outcome: outcomeOf(rt, ticketId, key, openAtSubmit, () => submission.wait(CTX)) };
}

// Whether the messages the model would read next hold `text`. A compaction replaces the entries before its cut with a
// summary, so a text that only they carried is gone from what the model reads, whichever Assignment first sent it.
async function readsText(rt: Runtime, lane: ConversationId, text: string): Promise<boolean> {
  const conversation = await rt.harness.conversation(lane, CTX);
  if (!conversation) throw new CoreError("unavailable", "the Executor conversation does not exist");
  const { messages } = await conversation.context(CTX);
  return messages.some((message) => {
    const content = message.content as string | readonly { readonly type: string; readonly text?: string }[];
    return (typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("")).includes(text);
  });
}

// P7 gives every Executor, profile or not, a work directory created before `start`. A profile-less Executor used
// to get no work directory at all. `ticketPath` is the only way an Executor should name a file inside it.
//
// Synchronous, and no promise to await, because `startAssignment` sits between the Ticket's start commit and the
// Executor's `start`: an await there is the extra tick `ticket-task.ts` keeps out of that window, and it hands the
// whole acknowledgement delivery the event loop first (packages/e2e/test/recovery/cascade.kill.test.ts caught it).
export function executorContextFor(rt: Runtime, ticket: TicketInput, lane: ConversationId | undefined): ExecutorContext {
  const workDir = join(workRootOf(rt), ticket.ticketId);
  mkdirSync(workDir, { recursive: true });
  const core = {
    report: async (report: Report): Promise<void> => {
      await rt.api.report(report);
    },
    progress: async (signal: AssignmentProgress): Promise<ProgressOutcome> =>
      progressOutcome(
        await rt.api.progress({
          ticketId: ticket.ticketId,
          text: signal.text,
        }),
      ),
  };
  const base = { core, workDir, ticketId: ticket.ticketId, claim: createFileClaimStore(workDir), ...(ticket.reportLanguage === undefined ? {} : { reportLanguage: ticket.reportLanguage }) };
  if (lane === undefined) return base;
  return {
    ...base,
    conversation: {
      submit: (input, key, options) => submitToExecutor(rt, ticket.ticketId, lane, input, key, options),
      reads: (text) => readsText(rt, lane, text),
    },
  };
}
