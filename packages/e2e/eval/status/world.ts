// Builds a scene's world on the real core (the Chord assembly of packages/core/test/kit.ts, MemoryStorage, the extension API's fake
// messenger and the scripted Executor of read-kit.ts that puts each Ticket into its state through core.report), posts the
// person's message and records what the Main model produced for it. Only the Main model varies: a scripted policy (--dry)
// or the real model (--yes).
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { periodsSettled } from "../../../core/test/follow-kit.ts";
import { deferred, lastOf, observedTelemetry, say, SOURCE, startPivot, withTimeout, type Last, type Scripted, type Started } from "../../../core/test/kit.ts";
import { waitStatus } from "../../../core/test/attention-kit.ts";
import { execForReads, type Kind as ReadKind } from "../../../core/test/read-kit.ts";
import { profileExecutor } from "../../../core/test/recovery-kit.ts";
import type { Scene } from "./scenes.ts";

export interface ToolCall {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

// One Main model output after the person's message: its tool calls and its text.
export interface Output {
  readonly calls: readonly ToolCall[];
  readonly text: string;
}

export interface Known {
  // Ticket id by world key.
  readonly ids: Readonly<Record<string, string>>;
  readonly startThreads: Readonly<Record<string, string>>;
}

export type MainDriver = FauxResponseFactory;

export interface Observation {
  readonly outputs: readonly Output[];
  readonly known: Known;
  readonly compactions: number;
}

const COMPACT_POLICY = { enabled: true, reserveTokens: 1000, keepRecentTokens: 1, backgroundTokens: 0 } as const;

function outputOf(message: AssistantMessage): Output {
  const calls: ToolCall[] = [];
  let text = "";
  for (const part of message.content) {
    if (part.type === "toolCall") calls.push({ name: part.name, args: part.arguments as Record<string, unknown> });
    if (part.type === "text") text += part.text;
  }
  return { calls, text };
}

const resolveThreads = (text: string, startThreads: Readonly<Record<string, string>>): string =>
  text.replace(/\{start:(\w+)\}/g, (_, key: string) => startThreads[key] ?? `unknown-${key}`);

export async function runScene(scene: Scene, driver: MainDriver): Promise<Observation> {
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
  const kinds = new Map<string, ReadKind>();
  const released = deferred<void>();
  const exec = execForReads(kinds, released.promise);
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  const pivot: Started = await startPivot({
    main,
    exec,
    executor: executor.extension,
    telemetry,
    ...(scene.compact === "before-question" ? { compaction: COMPACT_POLICY } : {}),
  });
  try {
    const ids: Record<string, string> = {};
    const startThreads: Record<string, string> = {};
    let started = 0;
    for (const ticket of scene.world) {
      kinds.set(ticket.brief, ticket.kind);
      const trigger = await pivot.messenger.emit({ text: `start ${ticket.brief}`, addressed: false });
      started += 1;
      const created = await pivot.core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: ticket.brief });
      ids[ticket.key] = created.ticketId;
      startThreads[ticket.key] = created.startThread;
      await executor.whenStarted(started);
      if (ticket.kind === "stopped") {
        await pivot.core.stop({ ticketId: created.ticketId });
        await waitStatus(pivot, telemetry, created.ticketId, "stopped");
      } else if (ticket.kind === "completed") {
        await telemetry.waitFor(periodsSettled(pivot, created.ticketId, 1), `Ticket ${created.ticketId} to end and seal`);
      } else {
        await waitStatus(pivot, telemetry, created.ticketId, ticket.kind);
      }
    }
    await withTimeout(pivot.probe.mainIdle(), "Main to finish the world's relays", 30_000);
    if (scene.compact === "before-question") await withTimeout(pivot.probe.compactMain(), "the compaction before the question", 30_000);
    listening = true;
    const known: Known = { ids, startThreads };
    current = { scene, known };
    await pivot.messenger.emit({ text: resolveThreads(scene.message, startThreads), addressed: true });
    if (scene.health.messenger === "down") await pivot.messenger.setConnected(false);
    gate.resolve();
    await withTimeout(pivot.probe.mainIdle(), "Main to answer the person", 300_000);
    return { outputs, known, compactions: await pivot.probe.mainCompactions() };
  } finally {
    current = undefined;
    released.resolve();
    await pivot.stop();
  }
}

// The scene and ids of the run in progress, for a policy driver (runs are sequential).
let current: { readonly scene: Scene; readonly known: Known } | undefined;
export const currentRun = (): { readonly scene: Scene; readonly known: Known } => {
  if (!current) throw new Error("no scene is running");
  return current;
};
