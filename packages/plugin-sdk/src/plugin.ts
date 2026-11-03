import type { PluginContext } from "./context.ts";
import type { HealthEntry } from "./health.ts";
import type { Assignment } from "./report.ts";
import type { ThreadKey } from "./thread.ts";
import type { Receive, Trigger } from "./trigger.ts";

// A hot reload swaps the facet but leaves what the old version started running, and a function captured before the
// reload stays the old version (e6), so the core stops the old plugin through this handle.
export interface PluginHandle {
  stop(): Promise<void>;
}

export type StartResult = void | PluginHandle;

interface PluginBase {
  readonly name: string;
  health?(): readonly HealthEntry[];
}

// The Source seam. Long-lived state (cursors, connections) belongs outside the plugin object: a reload builds a new one (e6).
export interface SourcePlugin extends PluginBase {
  start(receive: Receive, context: PluginContext): Promise<StartResult>;
}

export interface MessengerPlugin extends SourcePlugin {
  readonly kind: "messenger";
  // `messageId` is stable per outgoing message so a retry after Recovery does not post twice. "gone": the Thread no longer exists.
  send(threadKey: ThreadKey, text: string, messageId: string): Promise<"sent" | "gone">;
  // Takes the start Trigger, not a key: Discord opens the thread from the message id and Slack replies to the original
  // ts, and both live in trigger.raw (e4).
  openThread?(trigger: Trigger, title: string): Promise<ThreadKey>;
  // Oldest first. Only a count limit: the pinned agent-messenger has no before/after cursor for Discord (e4).
  threadContext(threadKey: ThreadKey, options?: { readonly limit?: number }): Promise<readonly Trigger[]>;
  extractReferences?(trigger: Trigger): readonly ThreadKey[];
  health(): readonly HealthEntry[];
}

// `start` resolves once the Assignment is running; results come back later through `context.core.report`.
export interface ExecutorPlugin extends PluginBase {
  readonly kind: "executor";
  start(assignment: Assignment, context: PluginContext): Promise<StartResult>;
  deliver(ticketId: string, input: string): Promise<void>;
  stop(ticketId: string): Promise<void>;
}

// Raises timer Triggers through `receive`.
export interface WatchdogPlugin extends SourcePlugin {
  readonly kind: "watchdog";
}

export type PivotPlugin = MessengerPlugin | ExecutorPlugin | WatchdogPlugin;

export type PivotPluginKind = PivotPlugin["kind"];

const KINDS: ReadonlySet<string> = new Set<PivotPluginKind>(["messenger", "executor", "watchdog"]);

export function definePivotPlugin<const P extends PivotPlugin>(plugin: P): P {
  const candidate = plugin as { kind?: unknown; name?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null) {
    throw new TypeError("Pivot plugin must be an object");
  }
  if (typeof candidate.kind !== "string" || !KINDS.has(candidate.kind)) {
    throw new TypeError(`Pivot plugin kind must be one of ${[...KINDS].join(", ")}`);
  }
  if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
    throw new TypeError("Pivot plugin name must be a non-empty string");
  }
  return plugin;
}

// A plugin's Chord facet contributes name -> plugin to the core's plugin table (e6). The core serves the table, so the
// SDK fixes only the value shape and needs no Chord import.
export type PivotPluginContribution = Readonly<Record<string, PivotPlugin>>;

export function contributePivotPlugin(plugin: PivotPlugin): PivotPluginContribution {
  definePivotPlugin(plugin);
  return { [plugin.name]: plugin };
}
