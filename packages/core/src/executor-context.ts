import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { ExecutorContext, ExecutorRun, Report, RunOutcome } from "@pivot/extension-api";
import { CTX } from "./ctx.ts";
import { TicketStateDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, findTicketIn, isEnded } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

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
    // A heartbeat (the progress tool) is not a claim about the run's outcome: a run that ends right after one still needs
    // its nudge, or a session that says "testing" once would never be asked for a result. A `progress` Report an extension
    // sends by hand carries no heartbeat mark and still counts.
    return first !== undefined && state.reportSeq > first && state.latestReport?.heartbeat !== true;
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

export function executorContextFor(rt: Runtime, ticket: TicketInput, lane: ConversationId | undefined): ExecutorContext {
  const core = {
    report: async (report: Report): Promise<void> => {
      await rt.api.report(report);
    },
  };
  if (lane === undefined) return { core };
  return { core, conversation: { submit: (input, key, options) => submitToExecutor(rt, ticket.ticketId, lane, input, key, options) } };
}
