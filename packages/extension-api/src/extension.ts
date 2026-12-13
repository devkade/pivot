import type { ChannelAPI } from "./channel-api.ts";
import type { ExecutorContext, SourceContext } from "./context.ts";
import type { ExecutorAgentProfile, ExecutorInput } from "./executor.ts";
import type { HealthEntry } from "./health.ts";
import type { Assignment } from "./report.ts";
import type { TriggerAPI } from "./trigger-api.ts";
import type { StartResult } from "./handle.ts";
import type { Receive } from "./trigger.ts";

export type { ExtensionHandle, StartResult } from "./handle.ts";

interface ExtensionBase {
  readonly name: string;
  health?(): readonly HealthEntry[];
}

// The Source seam. Long-lived state (cursors, connections) belongs outside the extension object: a reload builds a new one (e6).
export interface SourceExtension extends ExtensionBase {
  start(receive: Receive, context: SourceContext): Promise<StartResult>;
}

// One entry's trigger and/or channel capability, as Chord's health board and hot-reload bookkeeping see it. A
// settings entry contributes once to the Chord table (its own entry id), so this is the single object compose.ts
// registers per entry even when the entry provides both a TriggerAPI and a ChannelAPI (issue 04: they are two
// separate interfaces, no longer one fused MessengerExtension). `trigger-api.ts`/`channel-api.ts` define the clean
// shapes an extension package implements; this wrapper only carries them to the generic extension table.
export interface SurfaceExtension extends ExtensionBase {
  readonly kind: "surface";
  readonly triggerApi?: TriggerAPI;
  readonly channelApi?: ChannelAPI;
}

export interface Delivery {
  // Stable per delivered message: submitting the same key twice runs nothing twice.
  readonly key: string;
  // How this handoff reaches a turn that is still going, when the core has a say: `steer` joins the run at its next
  // request, `followUp` waits for the run to end. The core sets it from the person's own choice (`input.mode`), and an
  // Executor that runs a Durable conversation passes it to that conversation's submit.
  // Absent: the Executor's own rule, which for a conversation joins the running turn.
  readonly whenBusy?: "steer" | "followUp";
}

// `start` resolves once the Assignment is running, not when it ends; results come back later through
// `context.core.report`. Starting the same Assignment again (Recovery) must not run it twice. `stop` is idempotent, and
// no Report for the Ticket begins after it resolves. For a Durable Executor the core also aborts the conversation itself;
// `stop` then only releases what the extension started outside it (processes, timers).
//
// Two kinds, told apart by `agentProfile`:
// - With a profile, the core makes the Ticket's conversation, hands it in `context.conversation` and the extension drives it.
// - Without one (an external agent such as Claude Code or Codex), the core makes no conversation: the Executor does the
//   work itself and reports itself through `context.core.report`, owning its own progress. After a restart the core
//   calls `start` or `deliver` again for the same Assignment; the Executor then reattaches to the work it already
//   runs, or reports `failed`. It must never run the same Assignment twice.
// Several Executors can be configured; the person or Main picks one per Ticket, and the choice is kept on the Ticket.
export interface ExecutorExtension extends ExtensionBase {
  readonly kind: "executor";
  // What this Executor is for, in a sentence. Main reads it to choose between Executors, so say what it is good at.
  // The settings file may override it per entry.
  readonly description: string;
  // Declare it to run in the core's conversation (see executor.ts); omit it for an executor that runs elsewhere.
  agentProfile?(assignment: Assignment): ExecutorAgentProfile;
  start(assignment: Assignment, context: ExecutorContext): Promise<StartResult>;
  // Core handoffs send text first, then inline images. Forward the parts to a model, or use inputText deliberately for
  // a text-only adapter (it drops pictures but keeps their trace). A function property enforces this migration at build.
  readonly deliver: (ticketId: string, input: ExecutorInput, context: ExecutorContext, delivery: Delivery) => Promise<void>;
  stop(ticketId: string, context: ExecutorContext): Promise<void>;
}

// Today's Executor instance shape, extended with 07's four contract properties: `maxSessions` (counted by the core,
// never by the extension) and `reconcile` (every open, after Recovery, kills what still matches this Executor's naming
// for a Ticket no longer open). `name`/`health` drop once identity is the entry id alone (a later issue).
export interface ExecutorAPI extends ExecutorExtension {
  readonly maxSessions: number;
  reconcile?(context: {
    readonly openTickets: readonly string[];
    workDirOf(ticketId: string): string;
  }): Promise<void>;
}

// Raises timer Triggers through `receive`.
export interface WatchdogExtension extends SourceExtension {
  readonly kind: "watchdog";
}

export type PivotExtension = SurfaceExtension | ExecutorExtension | WatchdogExtension;

export type PivotExtensionKind = PivotExtension["kind"];

const KINDS: ReadonlySet<string> = new Set<PivotExtensionKind>(["surface", "executor", "watchdog"]);

export function definePivotExtension<const P extends PivotExtension>(extension: P): P {
  const candidate = extension as { kind?: unknown; name?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError("Pivot extension must be an object");
  }
  if (typeof candidate.kind !== "string" || !KINDS.has(candidate.kind)) {
    throw new TypeError(`Pivot extension kind must be one of ${[...KINDS].join(", ")}`);
  }
  if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
    throw new TypeError("Pivot extension name must be a non-empty string");
  }
  if (candidate.kind === "executor") {
    const description = (candidate as { description?: unknown }).description;
    if (typeof description !== "string" || description.trim() === "") {
      throw new TypeError("Pivot executor description must be a non-empty string");
    }
  }
  return extension;
}

// An extension's Chord facet contributes entryId -> extension to the core's extension table (e6). The core serves the
// table, so the SDK fixes only the value shape and needs no Chord import.
export type PivotExtensionContribution = Readonly<Record<string, PivotExtension>>;

// Keyed by `entryId` when the caller gives one (compose.ts always does: the settings entry is the identity, not this
// extension's own `name`, so two entries of one package key by two different entry ids). Falls back to `extension.name`
// for a caller with no entry of its own (a test building the table directly).
export function contributePivotExtension(extension: PivotExtension, entryId: string): PivotExtensionContribution {
  definePivotExtension(extension);
  return { [entryId]: extension };
}
