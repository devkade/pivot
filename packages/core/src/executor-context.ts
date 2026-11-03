import type { ConversationId } from "@earendil-works/pi-durable";
import type { ExecutorContext, ExecutorRun, Report, RunOutcome } from "@pivot/plugin-sdk";
import { CTX } from "./ctx.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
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

async function outcomeOf(
  rt: Runtime,
  ticketId: string,
  wait: () => Promise<{ status: string; reason?: string; answer?: unknown }>,
  reportedBefore: number,
): Promise<RunOutcome> {
  try {
    const settled = await wait();
    const reported = (rt.reportCounts.get(ticketId) ?? 0) > reportedBefore;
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

async function submitToExecutor(rt: Runtime, ticketId: string, lane: ConversationId, input: string, key: string): Promise<ExecutorRun> {
  const conversation = await rt.harness.conversation(lane, CTX);
  if (!conversation) throw new CoreError("unavailable", "the Executor conversation does not exist");
  const reportedBefore = rt.reportCounts.get(ticketId) ?? 0;
  const submission = await conversation.submit(
    { type: "input", content: input, requestId: `exec:${ticketId}:${key}`, whenBusy: "followUp" },
    CTX,
  );
  return { outcome: outcomeOf(rt, ticketId, () => submission.wait(CTX), reportedBefore) };
}

export function executorContextFor(rt: Runtime, ticket: TicketInput, lane: ConversationId | undefined): ExecutorContext {
  const core = {
    report: async (report: Report): Promise<void> => {
      await rt.api.report(report);
    },
  };
  if (lane === undefined) return { core };
  return { core, conversation: { submit: (input, key) => submitToExecutor(rt, ticket.ticketId, lane, input, key) } };
}
