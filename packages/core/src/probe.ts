import type { Message } from "@earendil-works/pi-ai";
import { AgentDoc, CompactionEntry, ResetEntry } from "@earendil-works/pi-durable";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { attachmentOf } from "./attachment.ts";
import type { PivotProbe } from "./failpoints.ts";
import { CTX } from "./ctx.ts";
import { OutboxDoc, TicketStateDoc, TriggerDoc } from "./docs.ts";
import { submitToExecutor } from "./executor-context.ts";
import { parseTriggerRefs, triggerKeyOf } from "./ids.ts";
import { sweepOutbox } from "./recovery.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, findTicketRead, inputOf, periodsIn } from "./ticket-lookup.ts";
import { triggerFromState } from "./trigger-state.ts";

const textOf = (message: Message): string => {
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
};

export function createProbe(rt: Runtime): PivotProbe {
  let late = 0;
  const taskOf = async (ticketId: string) => {
    const record = await findTicketRead(rt.harness, ticketId);
    if (!record) throw new Error(`probe: no Ticket ${ticketId}`);
    return record;
  };
  // The Executor conversation belongs to the Ticket's first period.
  const laneOf = async (ticketId: string) => {
    const lane = await rt.harness.commit(async (tx) => {
      const first = (await periodsIn(tx, ticketId))[0];
      if (!first) return undefined;
      return (await tx.scanConversations({ ownerTaskId: first.id }, 1)).items[0]?.id;
    }, CTX);
    if (lane === undefined) throw new Error(`probe: Ticket ${ticketId} has no Executor conversation`);
    return lane;
  };
  return {
    report: (request) => rt.api.report(request),
    async abortTicket(ticketId) {
      await rt.harness.abortTask((await taskOf(ticketId)).id, CTX);
    },
    async abortMain() {
      await rt.root.abort(CTX);
    },
    async submitLate(ticketId, input) {
      return (await submitToExecutor(rt, ticketId, await laneOf(ticketId), input, `probe:${++late}`)).outcome;
    },
    async pendingReceipts() {
      return [...((await rt.harness.snapshot(OutboxDoc, CTX))?.pending ?? [])];
    },
    async sweepOutbox() {
      await sweepOutbox(rt);
    },
    async sealed(ticketId) {
      const agent = await rt.harness.snapshot(AgentDoc, await laneOf(ticketId), CTX);
      return agent?.model === undefined;
    },
    async periods(ticketId) {
      const records = await rt.harness.commit((tx) => periodsIn(tx, ticketId), CTX);
      return records.map((record) => ({
        reason: inputOf(record).retry ? ("retry" as const) : inputOf(record).resume ? ("resume" as const) : ("start" as const),
        hasPrev: inputOf(record).prev !== null,
        status: endedOf(record) ?? ("open" as const),
      }));
    },
    async lastProgressAt(ticketId) {
      const record = await taskOf(ticketId);
      return (await rt.harness.snapshot(TicketStateDoc, record.id, CTX))?.lastProgressAt;
    },
    async mainIdle() {
      await rt.root.waitForIdle(CTX);
    },
    active() {
      return rt.harness.wake().active;
    },
    async compactMain() {
      await rt.harness.waitForTask(await rt.root.compact(undefined, CTX), CTX);
    },
    async mainContext() {
      const view = await rt.root.context(CTX);
      const marker = CompactionEntry.is(view.head) || ResetEntry.is(view.head) ? view.head.model?.[0] : undefined;
      // The head marker wraps the summary: `...compacted into the following summary:\n\n<summary>\n...\n</summary>`.
      const wrapped = marker === undefined ? undefined : textOf(marker);
      const summary = wrapped === undefined ? undefined : (/<summary>\n([\s\S]*)\n<\/summary>/.exec(wrapped)?.[1] ?? wrapped);
      return {
        ...(summary === undefined ? {} : { summary }),
        // `/clear`'s reset carries the header unwrapped, so a test reads it as it is.
        ...(ResetEntry.is(view.head) && wrapped !== undefined ? { reset: wrapped } : {}),
        messages: view.messages.length,
        chars: view.messages.reduce((sum, message) => sum + textOf(message).length, 0),
      };
    },
    async mainMessages() {
      const view = await rt.root.context(CTX);
      return view.messages.map((message) => ({ role: message.role as string, text: textOf(message) }));
    },
    async mainPrompt() {
      return (await rt.harness.snapshot(AgentDoc, rt.root.id, CTX))?.instructions;
    },
    async mainSettings() {
      const agent = await rt.harness.snapshot(AgentDoc, rt.root.id, CTX);
      return {
        ...(agent?.model === undefined ? {} : { model: `${agent.model.provider}/${agent.model.modelId}` }),
        ...(agent?.thinkingLevel === undefined ? {} : { thinkingLevel: agent.thinkingLevel }),
      };
    },
    async executorSettings(ticketId) {
      const agent = await rt.harness.snapshot(AgentDoc, await laneOf(ticketId), CTX);
      return {
        ...(agent?.model === undefined ? {} : { model: `${agent.model.provider}/${agent.model.modelId}` }),
        ...(agent?.maxTurns === undefined ? {} : { maxTurns: agent.maxTurns }),
      };
    },
    async executorPrompt(ticketId) {
      return (await rt.harness.snapshot(AgentDoc, await laneOf(ticketId), CTX))?.instructions;
    },
    async attachment(ref) {
      const stored = await attachmentOf(rt, ref);
      if (stored === undefined) return undefined;
      return { ref: stored.ref, mimeType: stored.mimeType, data: stored.data, base64Length: stored.base64Length, width: stored.width, height: stored.height };
    },
    async trigger(ref) {
      // Both readings of a ref (`ids.ts` `parseTriggerRefs`): a schedule's `schedule:schedule:<id>:<ms>` names the
      // Trigger that was received only at its first colon (#692).
      for (const reading of parseTriggerRefs(ref)) {
        const state = await rt.harness.snapshot(TriggerDoc, triggerKeyOf(reading.source, reading.triggerId), CTX);
        if (state !== undefined) return triggerFromState(state);
      }
      return undefined;
    },
    async mainCompactions() {
      let count = 0;
      let cursor: Awaited<ReturnType<typeof rt.root.entries>>["next"];
      do {
        const page = await rt.root.entries({ order: "ascending" }, 200, cursor, CTX);
        count += page.items.filter((entry: EntryRecord) => CompactionEntry.is(entry)).length;
        cursor = page.next;
      } while (cursor !== undefined);
      return count;
    },
  };
}
