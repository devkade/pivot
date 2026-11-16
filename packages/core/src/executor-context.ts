import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { AssignmentProgress, ExecutorContext, ExecutorRun, ProgressOutcome, Report, RunOutcome } from "@pivot/extension-api";
import type { ProgressResult } from "./api.ts";
import { createFileClaimStore } from "./claim-store.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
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

// A Ticket that ended while the run was in flight has a retired document: it is complete, so the run reported.
async function reportedSince(rt: Runtime, ticketId: string, key: string, openAtSubmit: boolean): Promise<boolean> {
  return rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return openAtSubmit;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    const first = state.submissions?.[key];
    // A heartbeat (the progress tool) and a mid-work note (the note tool) are not claims about the run's outcome: a run that
    // ends right after one still needs its nudge, or a session that says "testing" once would never be asked for a result. A
    // `progress` Report an extension sends by hand carries neither mark and still counts.
    const notAnOutcome = state.latestReport?.heartbeat === true || state.latestReport?.note === true;
    return first !== undefined && state.reportSeq > first && !notAnOutcome;
  }, CTX);
}

async function outcomeOf(
  rt: Runtime,
  ticketId: string,
  key: string,
  openAtSubmit: boolean,
  wait: () => Promise<{ status: string; reason?: string; answer?: unknown }>,
): Promise<RunOutcome> {
  try {
    const settled = await wait();
    const reported = await reportedSince(rt, ticketId, key, openAtSubmit);
    if (settled.status === "done") {
      const entry = await rt.harness.commit((tx) => tx.entry(settled.answer as never), CTX);
      const text = assistantText(entry?.model);
      return text === undefined ? { status: "answered", reported } : { status: "answered", reported, text };
    }
    return { status: settled.reason === "aborted" ? "aborted" : "unanswered", reported };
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
  return { outcome: outcomeOf(rt, ticketId, key, openAtSubmit, () => submission.wait(CTX)) };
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
