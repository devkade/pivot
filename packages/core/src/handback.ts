import type { Trigger } from "@pivot/plugin-sdk";
import type { HandbackInput, HandbackResult } from "./api.ts";
import { attachableOf, candidateLines, candidatesIn, type Candidate, type Found } from "./candidates.ts";
import { CTX } from "./ctx.ts";
import { triggerFromState } from "./create-ticket.ts";
import { ThreadDoc, TriggerDoc } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { threadDocKeyOf, triggerKeyOf, triggerRefOf } from "./ids.ts";
import { answerHow } from "./messages.ts";
import type { Runtime } from "./runtime-context.ts";

// A reason is one sentence, not a report: this is roughly two long sentences of room, well under QUESTION_MAX (2000).
export const REASON_MAX = 240;

const nonEmpty = (value: unknown): value is string => typeof value === "string" && value !== "";

function validate(input: HandbackInput): void {
  const ok =
    typeof input === "object" &&
    input !== null &&
    nonEmpty(input.ticketId) &&
    nonEmpty(input.source?.plugin) &&
    nonEmpty(input.source?.instance) &&
    nonEmpty(input.triggerId) &&
    typeof input.reason === "string" &&
    input.reason.trim() !== "";
  if (!ok) throw new CoreError("invalid_input", "handback: ticketId, source, triggerId and a one-sentence reason are required");
  if (input.reason.trim().length > REASON_MAX) throw new CoreError("invalid_input", `handback: reason is longer than ${REASON_MAX} characters; keep it to one sentence`);
}

// The same two blocks `receive`'s relay puts first (test/kit.ts's parseTrigger, test/follow-format.ts's parseCandidates),
// plus the handback's own reason, so the Main Session reads one shape whichever path put the Trigger in front of it.
function handbackText(trigger: Trigger, ticketId: string, reason: string, candidates: readonly Candidate[], canAttach: boolean, hasMessenger: boolean): string {
  const ref = triggerRefOf(trigger.source, trigger.triggerId);
  const [primary, ...others] = trigger.threadKeys;
  const lines = [
    `[trigger ${ref}] from ${trigger.author.name ?? trigger.author.id} in thread ${primary}`,
    `handed back by ticket ${ticketId}: ${reason}`,
    `addressed to Pivot: ${trigger.addressed ? "yes" : "no"}`,
    `answer: ${answerHow(primary, hasMessenger)}`,
  ];
  if (others.length > 0) lines.push(`also in threads: ${others.join(", ")}`);
  lines.push(...candidateLines(candidates, { canAttach }));
  lines.push("", trigger.text);
  return lines.join("\n");
}

export function handback(rt: Runtime, input: HandbackInput): Promise<HandbackResult> {
  validate(input);
  const { ticketId } = input;
  const reason = input.reason.trim();
  const key = triggerKeyOf(input.source, input.triggerId);
  return rt.telemetry.startSpan({ name: "pivot.handback", attributes: { ticketId } }, async (span) => {
    const messenger = rt.messenger(input.source.plugin);
    await rt.harness.commit(async (tx) => {
      const trigger = await tx.doc(TriggerDoc, key, null);
      if (!trigger.received) throw new CoreError("unknown_trigger", "handback: the Trigger was never received");
      trigger.delivered ??= [];
      const recorded = trigger.delivered.find((entry) => entry.ticketId === ticketId);
      if (!recorded) throw new CoreError("invalid_input", `handback: the Trigger was never delivered to ticket ${ticketId}`);
      if (recorded.handback) throw new CoreError("already_handed_back", `handback: ticket ${ticketId} already handed this Trigger back`);
      recorded.handback = { reason, at: rt.now() };

      // Read phase for candidates: every Thread the Trigger touches, exactly as `receive`'s read phase gathers them,
      // so the Main Session sees the same candidate set it would have if the message had come to it in the first place.
      const threads = [];
      for (const threadKey of trigger.threadKeys) threads.push(await tx.doc(ThreadDoc, threadDocKeyOf(threadKey), null));
      const referenceThreads = [];
      for (const referenceKey of trigger.references) referenceThreads.push(await tx.doc(ThreadDoc, threadDocKeyOf(referenceKey), null));
      const found: Found[] = [];
      for (const thread of threads) {
        for (const { ticketId: foundId, kind, at } of thread.subscriptions) {
          found.push({ ticketId: foundId, via: kind === "start" ? "start-thread" : "attached-thread", at });
        }
      }
      for (const thread of referenceThreads) {
        for (const { ticketId: foundId, at } of thread.subscriptions) found.push({ ticketId: foundId, via: "reference", at });
      }
      const candidates = await candidatesIn(tx, found);
      const candidateIds = candidates.map((candidate) => candidate.ticketId);
      trigger.disposition = { kind: "main-session", candidates: candidateIds, started: [], delivered: [] };

      const canAttach = attachableOf(messenger, trigger.threadKeys[0]!);
      await rt.root.submit(tx, {
        type: "input",
        content: handbackText(triggerFromState(trigger), ticketId, reason, candidates, canAttach, messenger !== undefined),
        requestId: `handback:${key}:${ticketId}`,
        whenBusy: "followUp",
        entry: {
          kind: "pivot.trigger",
          data: { triggerRef: triggerRefOf(input.source, input.triggerId), threadKey: trigger.threadKeys[0]!, text: trigger.text },
        },
      });
    }, CTX);

    rt.emit({ kind: "disposition", source: input.source, triggerId: input.triggerId, outcome: "handback", ticketIds: [ticketId] });
    span.setAttributes({ ticketId });
    return { ticketId };
  });
}
