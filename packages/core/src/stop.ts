import { AgentDoc, configure } from "@earendil-works/pi-durable";
import type { ConversationId, TaskId, Tx } from "@earendil-works/pi-durable";
import type { SourceInstance } from "@pivot/extension-api";
import type { StopInput, StopResult, TicketStatus } from "./api.ts";
import { statusOf } from "./attention.ts";
import { CTX } from "./ctx.ts";
import { TicketStateDoc, TicketThreadsDoc, TriggerDoc, type TicketStateValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import { executorContextFor } from "./executor-context.ts";
import { releaseRecord, type ReleasedCard } from "./handback.ts";
import { triggerRefOf } from "./ids.ts";
import { executorsCard, relayText } from "./receive.ts";
import type { Runtime } from "./runtime-context.ts";
import { endedOf, findTicketIn, inputOf, laneIn } from "./ticket-lookup.ts";
import type { TicketInput } from "./ticket-types.ts";

const STOP_WAIT_MS = 30_000;

export type StopTarget = { readonly ticketId: string; readonly taskId: number; readonly input: TicketInput };

export type Released = { readonly source: SourceInstance; readonly triggerId: string };

type Intent =
  | { readonly kind: "unknown" }
  | { readonly kind: "ended"; readonly status: TicketStatus }
  | { readonly kind: "aborted"; readonly target: StopTarget }
  | { readonly kind: "stopping"; readonly target: StopTarget; readonly released: readonly Released[] };

// F3's release: a stop withdraws the Mandate, so every Trigger this Ticket still holds and no Report ever covered goes
// back to Main, same as a `handback` the Executor never got to make. Runs inside the same commit that decides to stop,
// so the record and the release land atomically; Recovery (which only replays a stop whose intent commit already
// landed) needs no release step of its own. `retry`'s Executor switch (F4f) ends a period the same way, without a
// Report of its own, and calls this from its own commit for the same reason.
export async function releaseStranded(tx: Tx, rt: Runtime, ticketId: string, state: TicketStateValue, input: TicketInput): Promise<Released[]> {
  const released: Released[] = [];
  const cards: ReleasedCard[] = [];
  const keys: string[] = [];
  // Read phase: every table read (each Trigger's own `candidatesIn` scan, inside `releaseRecord`) runs here, before
  // the one admission below. pi-durable allows exactly one admission per commit (handback.ts's `admit` doc comment);
  // the record-side mutations `releaseRecord` makes are plain doc writes, which do not count against that limit, so
  // two or more stranded Triggers can share this one commit as long as their relays are joined into one submission.
  // Candidates come from the period's own delivery ledger AND from the session-scoped index, because a Trigger
  // `deliver`'s resumed branch baked into `TicketInput.resume` never reaches that ledger: reading the ledger alone
  // ended the Ticket and left such a Trigger nowhere (F4e's mirror image, `release-current-stop`). The index only
  // finds them; `releaseRecord` decides, from the Trigger's own record, which of them a release may still touch.
  const candidates = new Set<string>((await tx.doc(TicketThreadsDoc, ticketId, null)).pending);
  for (const entry of state.deliveries ?? []) {
    if (entry.key.startsWith("trigger:")) candidates.add(entry.key.slice("trigger:".length));
  }
  for (const key of candidates) {
    const trigger = await tx.doc(TriggerDoc, key, null);
    if (!trigger.received) continue;
    trigger.delivered ??= [];
    const recorded = trigger.delivered.find((item) => item.ticketId === ticketId);
    const out = await releaseRecord(tx, rt, trigger, ticketId, key, recorded, `ticket ${ticketId} was stopped`, state, input);
    if (!out) continue;
    cards.push(out);
    keys.push(key);
    released.push({ source: { extension: trigger.source.extension, instance: trigger.source.instance }, triggerId: trigger.triggerId });
  }
  // Write phase: the one admission this commit may make (see above), carrying every released Trigger's relay.
  if (cards.length > 0) {
    const first = cards[0]!;
    await rt.root.submit(tx, {
      type: "input",
      content: cards.map((card) => relayText(card.trigger, card.candidates, card.canAttach, card.hasMessenger, executorsCard(rt), rt.options.replyGuard === true)).join("\n\n---\n\n"),
      requestId: `release:${ticketId}:${keys.join(",")}`,
      whenBusy: "followUp",
      entry: {
        kind: "pivot.trigger",
        data: { triggerRef: triggerRefOf(first.trigger.source, first.trigger.triggerId), threadKey: first.trigger.threadKeys[0]!, text: first.trigger.text },
      },
    });
  }
  return released;
}

const laneOf = (rt: Runtime, taskId: number): Promise<ConversationId | null> =>
  rt.harness.commit(async (tx) => {
    const record = await tx.task(taskId as TaskId);
    return record ? ((await laneIn(tx, record)) as ConversationId | null) : null;
  }, CTX);

export async function extensionStop(rt: Runtime, target: StopTarget, lane: ConversationId | null): Promise<void> {
  const executor = rt.executors.of(target.input);
  if (!executor) return;
  try {
    await executor.extension.stop(target.ticketId, executorContextFor(rt, target.input, lane ?? undefined));
  } catch (error) {
    // An extension that cannot stop must not keep the Ticket from stopping (R8); the host sees it through onReport.
    rt.reportExtension(error);
  }
}

async function abortLane(rt: Runtime, lane: ConversationId): Promise<void> {
  await (await rt.harness.conversation(lane, CTX))?.abort(CTX);
}

// `abortTask` joins a phase invocation that is still running, so it belongs inside the bound with the wait for the end.
async function abortAndWait(rt: Runtime, taskId: number): Promise<void> {
  const waiting = (async () => {
    await rt.harness.abortTask(taskId as TaskId, CTX);
    await rt.failpoint("stop.after-task-abort");
    await rt.harness.waitForTask(taskId as TaskId, CTX);
  })();
  waiting.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CoreError("unavailable", "stop: the Ticket is still ending; repeat the call")),
      rt.options.stopWaitMs ?? STOP_WAIT_MS,
    );
  });
  try {
    await Promise.race([waiting, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// S4: a lane that is still configured (a foreign abort left it so, or a start phase created it after the intent commit) is
// sealed, told to the extension again, and aborted. In the ordinary case the lane is sealed already and nothing happens.
async function converge(rt: Runtime, target: StopTarget): Promise<void> {
  const lane = await laneOf(rt, target.taskId);
  if (lane === null) return;
  if ((await rt.harness.snapshot(AgentDoc, lane, CTX))?.model === undefined) return;
  await rt.harness.commit(async (tx) => {
    await configure(tx, lane, { model: null });
  }, CTX);
  await extensionStop(rt, target, lane);
  await abortLane(rt, lane);
}

// Steps S2 to S5 of a stop whose intent commit is durable. Idempotent at every step; the caller holds `rt.lock(ticketId)`.
// Shared by `stop` and by Recovery.
export async function carryOutStop(rt: Runtime, target: StopTarget): Promise<void> {
  const lane = await laneOf(rt, target.taskId);
  await extensionStop(rt, target, lane);
  if (lane !== null) await abortLane(rt, lane);
  await rt.failpoint("stop.after-conversation-abort");
  await abortAndWait(rt, target.taskId);
  await converge(rt, target);
  rt.emit({ kind: "ticket-finished", ticketId: target.ticketId, outcome: "stopped" });
}

export function stop(rt: Runtime, input: StopInput): Promise<StopResult> {
  const ticketId: unknown = input?.ticketId;
  if (typeof ticketId !== "string" || ticketId === "") throw new CoreError("invalid_input", "stop: a ticketId is required");
  return rt.telemetry.startSpan({ name: "pivot.stop", attributes: { ticketId } }, async (span) => {
    const result = await rt.lock(ticketId, async (): Promise<StopResult> => {
      await rt.failpoint("stop.before-commit");

      // S1, the intent commit: the one place where a stop beats or loses against a Report or a deliver (X-1).
      const intent = await rt.harness.commit(async (tx): Promise<Intent> => {
        const latest = await findTicketIn(tx, ticketId);
        if (!latest) return { kind: "unknown" };
        const target: StopTarget = { ticketId, taskId: latest.id as number, input: inputOf(latest) };
        const ended = endedOf(latest);
        if (ended === "stopped") return { kind: "aborted", target };
        if (ended !== undefined) return { kind: "ended", status: ended };
        const state = await tx.doc(TicketStateDoc, latest.id as TaskId);
        if (state.result !== null) return { kind: "ended", status: statusOf(undefined, state) };
        let released: Released[] = [];
        if (state.stopping !== true) {
          state.stopping = true;
          const lane = await laneIn(tx, latest);
          if (lane !== null) await configure(tx, lane as ConversationId, { model: null });
          // Gated the same way handback is: off, a stop must relay nothing new.
          if (rt.options.routing?.fanout === true) released = await releaseStranded(tx, rt, ticketId, state, target.input);
        }
        return { kind: "stopping", target, released };
      }, CTX);

      if (intent.kind === "unknown") throw new CoreError("unknown_ticket", `stop: no Ticket ${ticketId}`);
      if (intent.kind === "ended") return { result: "already_ended", ticketId, status: intent.status };
      if (intent.kind === "aborted") {
        await converge(rt, intent.target);
        return { result: "already_stopped", ticketId };
      }
      for (const item of intent.released) {
        rt.emit({ kind: "disposition", source: item.source, triggerId: item.triggerId, outcome: "handback", ticketIds: [ticketId] });
      }
      await rt.failpoint("stop.after-intent-commit");
      await carryOutStop(rt, intent.target);
      return { result: "stopped", ticketId };
    });
    span.setAttributes({ result: result.result });
    return result;
  });
}
