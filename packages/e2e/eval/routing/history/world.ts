// One history case's world: the Ticket the person's message belonged to, in the state the session had it, and that
// message posted in its Thread so the router draws the candidate card the real Main model reads. Built on the real core
// (`packages/core/test/kit.ts` assembly), so a read Main asks for is answered by the product itself and the decision is
// recorded after however many turns Main takes.
//
// It reproduces the one card the case is about: the other cards a Trigger happened to carry are not rebuilt, because the
// case's question is deliver against create for that one deliverable.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import {
  call,
  deferred,
  lastOf,
  observedTelemetry,
  profileExecutor,
  say,
  scripted,
  SOURCE,
  startPivot,
  withTimeout,
  type Last,
  type Scripted,
  type Started,
} from "@pivot/core/testing";
import type { HistoryCase } from "./cases.ts";

export interface Output {
  readonly calls: readonly { readonly name: string; readonly args: string }[];
  readonly text: string;
}

export interface CaseObservation {
  readonly outputs: readonly Output[];
  /** The Ticket the message was about, in this world's ids. */
  readonly ticketId: string;
  /** What the core did with the message: the Tickets it started and the ones it delivered to, refusals excluded. */
  readonly delivery: readonly string[];
  readonly started: readonly string[];
  /** The Ticket's state after the turn, so a resume can be told from a refusal. */
  readonly stage: string | undefined;
  readonly assignments: number;
}

export type MainDriver = FauxResponseFactory;

function outputOf(message: AssistantMessage): Output {
  const calls: { name: string; args: string }[] = [];
  let text = "";
  for (const part of message.content) {
    if (part.type === "toolCall") calls.push({ name: part.name, args: JSON.stringify(part.arguments) });
    if (part.type === "text") text += part.text;
  }
  return { calls, text };
}

/** The person's words with every Ticket id the session used pointing at the one this world builds (its first Ticket). */
export function messageOf(c: HistoryCase, displayId = "T-1"): string {
  return c.message.replace(/T-\d+/g, displayId);
}

export async function runCase(c: HistoryCase, driver: MainDriver): Promise<CaseObservation> {
  const outputs: Output[] = [];
  let listening = false;
  const gate = deferred<void>();
  const calls: Last[] = [];
  const main: Scripted = {
    calls,
    async factory(context, options, state, model) {
      calls.push(lastOf(context.messages));
      if (!listening) return say("ok");
      await gate.promise;
      const message = await driver(context, options, state, model);
      outputs.push(outputOf(message));
      return message;
    },
    whenCalls: () => Promise.resolve(),
  };

  const card = c.cards[0]!;
  const reportState = card.stage === "dropped" ? "dropped" : "ready";
  const reportText = card.latest.replace(/^(?:ready|dropped): /, "") || c.note;
  // The Executor's one report is the Ticket's own: its text becomes the card's `latest:` line.
  const exec = scripted((last) =>
    last.role === "toolResult" ? say("finished") : call("report", { state: reportState, text: reportText, evidence: "the Ticket's own check passed" }),
  );
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot: Started = await startPivot({ main, exec, executor: executor.extension, telemetry });
  try {
    const brief = `${card.goal}\n\nDeliverable: the work this line names, as one mergeable change.`;
    const trigger = await pivot.messenger.emit({ text: `start: ${card.goal}`, addressed: false });
    const created = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief });
    await withTimeout(
      telemetry.waitFor(async () => {
        const view = await pivot.core.read({ kind: "ticket", ticketId: created.ticketId });
        return view !== undefined && (view.stage === "completed" || view.stage === "dropped");
      }, `Ticket ${created.ticketId} to end as ${card.stage}`),
    );
    await withTimeout(pivot.probe.mainIdle(), "Main to finish the world's relays", 120_000);
    listening = true;
    const person = await pivot.messenger.emit({ text: messageOf(c), inThread: created.startThread as never });
    gate.resolve();
    await withTimeout(pivot.probe.mainIdle(), "Main to answer the person", 300_000);
    // The disposition is the core's own record of what the turn did: a delivery it refused is not in it, which is why
    // the evaluation scores this rather than the tool call the model attempted.
    const disposition = await pivot.core.read({ kind: "disposition", source: SOURCE, triggerId: person.triggerId });
    const view = await pivot.core.read({ kind: "ticket", ticketId: created.ticketId });
    return {
      outputs,
      ticketId: created.ticketId,
      delivery: disposition?.kind === "main-session" ? [...disposition.delivered] : [],
      started: disposition?.kind === "main-session" ? [...disposition.started] : [],
      stage: view?.stage,
      assignments: view?.assignments ?? 0,
    };
  } finally {
    await pivot.stop();
  }
}
