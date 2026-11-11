// Builds each scene on the real core (the Chord assembly of packages/core/test/kit.ts, MemoryStorage, the extension API's fake
// messenger), with one open Ticket and one follow-up in its own start-thread, `routing.fanout` set per `setting`.
// Off: the follow-up always reaches Main (today's path); the real Main model (`cappedRealDriver`) decides. On: the
// Thread subscribes exactly one open Ticket, so `fanoutOwnerOf` (receive.ts) hands the follow-up straight to the
// Executor; the real Executor model decides whether to absorb it or call `handback`, and only a handback brings it
// back to the real Main model at all. The Executor's own setup turn (the assignment brief) is always scripted, a
// fixed "report progress" ack: this keeps the Ticket reliably open before the follow-up is posted, at the cost of
// zero model calls, and is the one place `setting === "on"`'s Executor is not the real model (see run.ts's header).
import type { AssistantMessage, Message, Model, Models, ModelThinkingLevel, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { builtinExecutorInstructions } from "@pivot/core";
import type { Assignment, ExecutorAgentProfile, ExecutorExtension } from "@pivot/extension-api";
import { threadKey } from "@pivot/extension-api";
import { deferred, lastOf, say, SOURCE, startPivot, withTimeout, type Last, type Scripted, type Started } from "../../../core/test/kit.ts";
import { profileExecutor } from "../../../core/test/recovery-kit.ts";
import type { Scene } from "./scenes.ts";

// Wording-only variants for the ab-real-wording.md experiment (.re0/iteration/v3-superagent-fanout/). Neither
// touches packages/core/src: the handback description is patched into the real model's request context, right
// where it is already carried as the `handback` entry of the leading system message's `toolsAdded` (normalizeContext,
// pi-ai/utils/transcript.ts); the Executor instructions sentence is appended through the test fixture's own
// `agentProfile`, the same seam `profileExecutor` (recovery-kit.ts) already exposes. `core`'s `handbackTool`
// description (tools.ts:294) and `profileExecutor`'s `instructions` (recovery-kit.ts) are untouched; what ships, if
// anything, is a product change to those two lines, made after this measurement, not by it.
// "product"/"product-baseline" (ab-real-wording.md's F5c addendum): the wording variants above (V1-V3) run on
// `profileExecutor`'s fixture, whose own instructions are one fixed line ("Do the work, check it, report ready.");
// shipping V2's sentence is a change to the production built-in Executor's own `INSTRUCTIONS`
// (packages/core/src/builtin-executor.ts), which this fixture does not measure. These two variants replace the
// fixture's instructions outright with the real product text, `builtinExecutorInstructions` (exported by
// @pivot/core, imported here, never copied), built with `routing.fanout` on either way (the switch this eval
// already runs with): "product" is what ships (the sentence included), "product-baseline" is the same real text
// without it, the counterfactual the fixture-only baseline could not give (it never ran the product instructions).
// Neither touches packages/core/src; both read the same exported function the shipped code calls.
export type VariantId = "v1-handback" | "v2-instructions" | "v3-both" | "product" | "product-baseline";

export interface Variant {
  readonly id: VariantId;
  readonly label: string;
  readonly handbackDescription?: string;
  readonly execInstructionsSuffix?: string;
  // Replaces the Executor's instructions outright instead of appending to the fixture's one-liner. Takes priority
  // over execInstructionsSuffix when both are set (no variant here sets both).
  readonly execInstructionsOverride?: string;
}

const V1_HANDBACK_DESCRIPTION =
  "Hand back anything this ticket's Executor cannot act on with its own tools (report or handback): a cancel or stop request, a thanks or a status question, or a request for different work. Give one sentence saying why. The core gives it back to the Main Session as a candidate; never drop an unrelated message silently.";

const V2_EXEC_INSTRUCTIONS_SUFFIX =
  "Stop, cancel, thanks and status questions belong to the Main Session: hand them back with handback, never answer them yourself.";

export const VARIANTS: Readonly<Record<VariantId, Variant>> = {
  "v1-handback": { id: "v1-handback", label: "V1 handback description only", handbackDescription: V1_HANDBACK_DESCRIPTION },
  "v2-instructions": { id: "v2-instructions", label: "V2 Executor instructions only", execInstructionsSuffix: V2_EXEC_INSTRUCTIONS_SUFFIX },
  "v3-both": {
    id: "v3-both",
    label: "V3 both",
    handbackDescription: V1_HANDBACK_DESCRIPTION,
    execInstructionsSuffix: V2_EXEC_INSTRUCTIONS_SUFFIX,
  },
  product: { id: "product", label: "product instructions, what ships", execInstructionsOverride: builtinExecutorInstructions(true) },
  "product-baseline": {
    id: "product-baseline",
    label: "product instructions, without the fan-out sentence",
    execInstructionsOverride: builtinExecutorInstructions(false),
  },
};

export interface ToolCall {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

// One model turn: its tool calls (if any) and its text.
export interface Output {
  readonly calls: readonly ToolCall[];
  readonly text: string;
}

export interface RealModels {
  readonly models: Models;
  readonly mainModel: Model<string>;
  readonly executorModel: Model<string>;
  readonly thinkingLevel: ModelThinkingLevel;
}

export type Setting = "off" | "on";

export interface Observation {
  readonly setting: Setting;
  // Every real-model turn Main made deciding this follow-up (and, on, the handback notice it may have caused).
  readonly mainOutputs: readonly Output[];
  // Every real-model turn the Executor made on the follow-up (on only; off's Executor never sees a real model).
  readonly execOutputs: readonly Output[];
  readonly mainTokens: number;
  readonly execTokens: number;
  // Hit the per-scene turn cap (MAX_MAIN_TURNS / MAX_EXEC_TURNS): the run is bounded, not a full measurement.
  readonly mainCapped: boolean;
  readonly execCapped: boolean;
}

// Bounds one scene's worst case: a decision turn plus its tool-result continuation, with one turn of slack.
const MAX_MAIN_TURNS = 3;
const MAX_EXEC_TURNS = 3;

// deliveryText's own line (messages.ts): what tells the Executor's setup turn (the assignment brief) apart from the
// person's follow-up once it is delivered, directly (fan-out) or through Main's own `deliver` tool call.
const FOLLOWUP_MARKER = "wrote in thread";

function textOf(message: Message): string {
  const content = message.content as string | { type: string; text?: string }[];
  return typeof content === "string" ? content : content.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
}

function outputOf(message: AssistantMessage): Output {
  const calls: ToolCall[] = [];
  let text = "";
  for (const part of message.content) {
    if (part.type === "toolCall") calls.push({ name: part.name, args: part.arguments as Record<string, unknown> });
    if (part.type === "text") text += part.text;
  }
  return { calls, text };
}

type RawDriver = (context: TranscriptContext, options: SimpleStreamOptions | undefined) => Promise<AssistantMessage>;

// Calls the real model, records every turn into `sink` and every turn's token usage into `tokens`, and stops after
// `cap` turns: the capped turn returns plain text with no further model call, so one scene's worst case is bounded
// regardless of how long a real model keeps calling tools. `onSettle` fires once, the moment a turn needs no more
// model calls to finish: a plain-text turn (no tool call) or the cap itself.
function cappedRealDriver(
  model: Model<string>,
  models: Models,
  thinkingLevel: ModelThinkingLevel,
  sink: Output[],
  tokens: { total: number },
  cap: number,
  capped: { hit: boolean },
  onSettle: () => void,
): RawDriver {
  return async (context, options) => {
    if (sink.length >= cap) {
      capped.hit = true;
      onSettle();
      return say("(turn cap reached; stopping here)");
    }
    const message = await models.completeSimple(model, context, {
      ...(thinkingLevel === "off" ? {} : { reasoning: thinkingLevel }),
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    const out = outputOf(message);
    sink.push(out);
    tokens.total += message.usage.totalTokens;
    if (out.calls.length === 0) onSettle();
    return message;
  };
}

// V1/V3: replaces the `handback` tool's description in every system message that carries one, leaving its schema
// and the `report` tool untouched. Tool declarations live structurally in `message.toolsAdded` (not as rendered
// text) until a provider-specific encoder serializes them just before the request leaves the process, so this is a
// clone-and-patch of the same TranscriptContext shape the real driver would otherwise send unchanged.
function withHandbackDescription(driver: RawDriver, description: string): RawDriver {
  return (context, options) => driver(patchHandbackDescription(context, description), options);
}

export function patchHandbackDescription(context: TranscriptContext, description: string): TranscriptContext {
  const messages = context.messages.map((message) => {
    const toolsAdded = (message as { toolsAdded?: { name: string; description: string }[] }).toolsAdded;
    if (message.role !== "system" || !toolsAdded) return message;
    return { ...message, toolsAdded: toolsAdded.map((tool) => (tool.name === "handback" ? { ...tool, description } : tool)) };
  });
  return { ...context, messages };
}

// V2/V3: the one added sentence goes on the Executor's own agentProfile.instructions, the same seam a real Executor
// extension exposes (ExecutorAgentProfile.instructions, extension-api's extension.ts); `profileExecutor` itself (recovery-kit.ts)
// is never edited, only wrapped.
function withExecInstructionsSuffix(extension: ExecutorExtension, suffix: string): ExecutorExtension {
  if (!extension.agentProfile) return extension;
  const agentProfile = extension.agentProfile;
  return {
    ...extension,
    agentProfile: (assignment: Assignment): ExecutorAgentProfile => {
      const profile = agentProfile(assignment);
      return { ...profile, instructions: `${profile.instructions} ${suffix}` };
    },
  };
}

// "product"/"product-baseline": replaces the fixture's instructions outright with the real product text, so the
// sentence (when present) competes with the real instructions' own length, not with the fixture's one line.
function withExecInstructionsOverride(extension: ExecutorExtension, instructions: string): ExecutorExtension {
  if (!extension.agentProfile) return extension;
  const agentProfile = extension.agentProfile;
  return {
    ...extension,
    agentProfile: (assignment: Assignment): ExecutorAgentProfile => ({ ...agentProfile(assignment), instructions }),
  };
}

// A Scripted whose `calls`/`whenCalls` track every factory invocation, whichever branch answered it.
function withWaiters(): { readonly calls: Last[]; push(last: Last): void; whenCalls(count: number): Promise<void> } {
  const calls: Last[] = [];
  const waiters: { count: number; resolve: () => void }[] = [];
  return {
    calls,
    push(last) {
      calls.push(last);
      for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve();
    },
    whenCalls(count) {
      if (calls.length >= count) return Promise.resolve();
      return new Promise((resolve) => waiters.push({ count, resolve }));
    },
  };
}

// Main's driver: every call is real from the first, because this harness never gives Main a setup turn (the Ticket
// is created through `pivot.core.createTicket` directly, as the status eval does); Main is only ever invoked to
// decide the follow-up (off) or the handback notice (on).
function mainScripted(driver: RawDriver): Scripted {
  const w = withWaiters();
  return {
    calls: w.calls,
    async factory(context, options) {
      w.push(lastOf(context.messages));
      return driver(context, options);
    },
    whenCalls: (count) => w.whenCalls(count),
  };
}

// Off's Executor: a fixed ack script, never the real model. Fan-out is off, so the follow-up is never the Executor's
// decision; keeping it scripted costs nothing and cannot itself move any of this scene set's counters. The ack is
// plain text, not a `report` call: a Ticket's stage is purely whether its task has ended (ticket-lookup.ts's
// `isEnded`), never its report history, so skipping report here keeps setup from ever reaching Main at all
// (report.ts submits every report, even "progress", to the root conversation; that submission is not the follow-up
// this scene set measures, and would otherwise cost Main a turn, and confuse the classifier, before it ever arrives).
function ackExecScripted(): Scripted {
  const w = withWaiters();
  return {
    calls: w.calls,
    factory(context) {
      w.push(lastOf(context.messages));
      return say("starting now");
    },
    whenCalls: (count) => w.whenCalls(count),
  };
}

// On's Executor: the same no-report ack for the assignment's own setup turn, then the real model from the moment a
// delivery (the follow-up, marked by FOLLOWUP_MARKER) is the thing being answered, for every turn after that,
// including the tool-result continuation of whatever it calls. A category B scene can make Main call create_ticket
// after the handback, which starts a second, brand-new Executor conversation on this same shared extension; its own
// first message is always the fresh assignment brief, never containing FOLLOWUP_MARKER, so keying "real" by each
// conversation's own first message (stable for that conversation's whole life) keeps the second ticket's setup
// scripted, instead of inheriting "real" from the first ticket's follow-up.
function execScripted(driver: RawDriver): Scripted {
  const w = withWaiters();
  const real = new Set<string>();
  return {
    calls: w.calls,
    async factory(context, options) {
      const last = lastOf(context.messages);
      w.push(last);
      // The conversation's own first non-system message, stable for its whole life: every ticket on this shared
      // extension gets the fixed system instructions (agentProfile's text, identical for all of them), so `messages[0]`
      // alone cannot tell two tickets apart; their assignment briefs can.
      const first = context.messages.find((message) => (message.role as string) !== "system");
      const key = first ? textOf(first) : "";
      if (!real.has(key) && last.role !== "toolResult" && last.text.includes(FOLLOWUP_MARKER)) real.add(key);
      if (!real.has(key)) return say("starting now");
      return driver(context, options);
    },
    whenCalls: (count) => w.whenCalls(count),
  };
}

export async function runScene(scene: Scene, setting: Setting, real: RealModels, variant?: Variant): Promise<Observation> {
  const mainOutputs: Output[] = [];
  const execOutputs: Output[] = [];
  const mainTokens = { total: 0 };
  const execTokens = { total: 0 };
  const mainCapped = { hit: false };
  const execCapped = { hit: false };
  const execSettled = deferred<void>();

  const main = mainScripted(cappedRealDriver(real.mainModel, real.models, real.thinkingLevel, mainOutputs, mainTokens, MAX_MAIN_TURNS, mainCapped, () => {}));
  const executor = profileExecutor({ submit: true });
  const execExtension = variant?.execInstructionsOverride
    ? withExecInstructionsOverride(executor.extension, variant.execInstructionsOverride)
    : variant?.execInstructionsSuffix
      ? withExecInstructionsSuffix(executor.extension, variant.execInstructionsSuffix)
      : executor.extension;
  const exec =
    setting === "on"
      ? execScripted(
          variant?.handbackDescription
            ? withHandbackDescription(cappedRealDriver(real.executorModel, real.models, real.thinkingLevel, execOutputs, execTokens, MAX_EXEC_TURNS, execCapped, execSettled.resolve), variant.handbackDescription)
            : cappedRealDriver(real.executorModel, real.models, real.thinkingLevel, execOutputs, execTokens, MAX_EXEC_TURNS, execCapped, execSettled.resolve),
        )
      : ackExecScripted();

  const pivot: Started = await startPivot({ main, exec, executor: execExtension, routing: { fanout: setting === "on" } });
  try {
    const started = await pivot.messenger.emit({ text: `start ${scene.ticketBrief}`, addressed: false });
    const created = await pivot.core.createTicket({ source: SOURCE, triggerId: started.triggerId, brief: scene.ticketBrief });
    await executor.whenStarted(1);
    // The known F5 lesson (ab.md): `whenStarted` only waits for `extension.start` to begin, not for the Executor's own
    // first turn (the assignment ack) to land. Waiting on the exec script's own call count avoids posting the
    // follow-up into a Ticket whose "open" bookkeeping has not caught up yet. One call, because the ack itself makes
    // no tool call and so needs no tool-result continuation.
    await withTimeout(exec.whenCalls(1), `${scene.id} ${setting}: the Ticket's own first Executor turn to settle`, 60_000);

    await pivot.messenger.emit({ text: scene.followUp, inThread: threadKey(created.startThread), addressed: true });

    if (setting === "off") {
      await withTimeout(pivot.probe.mainIdle(), `${scene.id} off: Main to decide on the follow-up`, 120_000);
    } else {
      // Settles the moment the Executor's follow-up turn needs no more real-model calls: a plain-text final answer,
      // or the turn cap. A one-turn absorb (no tool call at all) settles immediately; a handback settles one turn
      // later, once its tool-result continuation lands.
      await withTimeout(execSettled.promise, `${scene.id} on: the Executor's follow-up turn to settle`, 180_000);
      if (execOutputs.some((output) => output.calls.some((toolCall) => toolCall.name === "handback"))) {
        await withTimeout(pivot.probe.mainIdle(), `${scene.id} on: Main to decide on the handed-back follow-up`, 120_000);
      }
    }

    return { setting, mainOutputs, execOutputs, mainTokens: mainTokens.total, execTokens: execTokens.total, mainCapped: mainCapped.hit, execCapped: execCapped.hit };
  } finally {
    await pivot.stop();
  }
}
