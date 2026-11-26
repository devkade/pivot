import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AssistantEntry, UserEntry, type Conversation, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import type { AssignmentProgress, ExecutorContext, ExecutorRun, ProgressOutcome, Report, RunOutcome } from "@pivot/extension-api";
import type { ProgressResult } from "./api.ts";
import { createFileClaimStore } from "./claim-store.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc, type StoredReport } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, findTicketIn, isEnded } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

// The one shared root every Executor's Tickets work under (P7), the same one the built-in Executor's agentProfile
// already names (builtin-executor.ts). A core without a configured built-in Executor (only external entries) still
// needs somewhere real: a directory under the OS temp root, so every Executor still gets one.
export function workRootOf(rt: Runtime): string {
  return rt.options.builtinExecutor?.workRoot ?? join(tmpdir(), "pivot-tickets");
}

function progressOutcome(result: ProgressResult): ProgressOutcome {
  if (result.result === "relayed") return "relayed";
  if (result.result === "skipped") return "throttled";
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
    if (state.submissions[key] === undefined) state.submissions[key] = state.reportSeq;
    return "open";
  }, CTX);
}

// The Report states that say something about how a run ended: everything except `progress`, which a session sends while it
// is still working, whether the progress tool marked it a heartbeat or a note (its `note` field, S11). `idle` is one of them on purpose: a session that
// reports idle is deliberately waiting for a person, and a nudge would only force it to fail the Ticket.
const REPORTED_STATES: ReadonlySet<string> = new Set(["ready", "failed", "dropped", "blocked", "idle"]);

// A `progress` Report that asks the person a question also answers the run: the session handed a decision to a person and
// is waiting, the Ticket reads `attention`, and Main asks. Nudging it would only push the session to report `failed`
// before the person had a chance to answer (packages/e2e compaction K4 failed that way). A `progress` Report with no
// question, a heartbeat or a note, still does not count.
function endsRun(report: StoredReport): boolean {
  if (REPORTED_STATES.has(report.state)) return true;
  return report.state === "progress" && typeof report.question === "string" && report.question.trim() !== "";
}

// A Ticket that ended while the run was in flight has a retired document: it is complete, so the run reported.
//
// `reported` used to be "any Report since the submission", so a `report(state: progress)` counted as the run having done
// its job: a session that reported progress and was then cut off at `maxTurns` left the Ticket in `settle` with no run
// left, no nudge and no `failed` Report, and a restart could not revive it (ticket 4d1a98966bb7e16e). A progress Report
// is a heartbeat about the work, never a claim about the run's outcome, so only a Report in one of the states above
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
    return first !== undefined && state.reportSeq > first && latest !== null && endsRun(latest);
  }, CTX);
}

// allow-comment: past this many entries a run certainly had working answers; the scan only needs the first one and the run's end
const PROGRESS_SCAN_ENTRIES = 400;

// allow-comment: read from the run's own entries (its input to the next input), so a Recovery re-walk judges each old run alike
async function runOfInput(conversation: Conversation, input: number): Promise<{ readonly progressed: boolean; readonly endedAt?: number }> {
  let progressed = false;
  let endedAt: number | undefined;
  let cursor: Parameters<Conversation["entries"]>[2];
  for (let seen = 0; seen < PROGRESS_SCAN_ENTRIES; ) {
    const page = await conversation.entries({ minEntryId: (input + 1) as never, order: "ascending" }, 50, cursor, CTX);
    for (const entry of page.items) {
      if (UserEntry.is(entry)) return { progressed, ...(endedAt === undefined ? {} : { endedAt }) };
      const message = entry.model?.[0] as { readonly role?: string; readonly stopReason?: string; readonly timestamp?: number } | undefined;
      if (typeof message?.timestamp === "number") endedAt = message.timestamp;
      if (AssistantEntry.is(entry) && message?.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted") progressed = true;
    }
    seen += page.items.length;
    if (page.next === undefined || page.items.length === 0) break;
    cursor = page.next;
  }
  return { progressed, ...(endedAt === undefined ? {} : { endedAt }) };
}

async function outcomeOf(
  rt: Runtime,
  ticketId: string,
  key: string,
  openAtSubmit: boolean,
  conversation: Conversation,
  wait: () => Promise<{ status: string; reason?: string; answer?: unknown; entry?: unknown }>,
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
    return {
      status: settled.reason === "aborted" ? "aborted" : "unanswered",
      reported,
      ...(reason === undefined ? {} : { reason }),
      ...(reason === "model_error" && typeof settled.entry === "number" ? await runOfInput(conversation, settled.entry) : {}),
    };
  } catch {
    return { status: "aborted", reported: false };
  }
}

export async function submitToExecutor(
  rt: Runtime,
  ticketId: string,
  lane: ConversationId,
  input: string,
  key: string,
  options?: { readonly whenBusy?: "steer" | "followUp" },
): Promise<ExecutorRun> {
  const conversation = await rt.harness.conversation(lane, CTX);
  if (!conversation) throw new CoreError("unavailable", "the Executor conversation does not exist");
  const recorded = await recordSubmission(rt, ticketId, key);
  if (recorded === "stopped") return { outcome: Promise.resolve({ status: "aborted", reported: false }) };
  const openAtSubmit = recorded === "open";
  const submission = await conversation.submit(
    { type: "input", content: input, requestId: `exec:${ticketId}:${key}`, whenBusy: options?.whenBusy ?? "followUp" },
    CTX,
  );
  await rt.failpoint("exec.after-submit");
  return { outcome: outcomeOf(rt, ticketId, key, openAtSubmit, conversation, () => submission.wait(CTX)) };
}

// P7's one work directory per Ticket, created before `start` for every Executor, profile or not (the structural fix for
// verify-pivot run 20261112-130715: a profile-less Executor got no `workDir` at all, so nothing in the contract said
// where its writes belonged). `ticketPath` is still the only way an Executor should name a file inside it; this
// directory is what it is safe relative to.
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
          step: signal.step,
          ...(signal.detail === undefined ? {} : { detail: signal.detail }),
          ...(signal.blocker === undefined ? {} : { blocker: signal.blocker }),
        }),
      ),
  };
  const base = { core, workDir, ticketId: ticket.ticketId, claim: createFileClaimStore(workDir) };
  if (lane === undefined) return base;
  return { ...base, conversation: { submit: (input, key, options) => submitToExecutor(rt, ticket.ticketId, lane, input, key, options) } };
}
