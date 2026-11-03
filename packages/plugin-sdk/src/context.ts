import type { ExecutorConversation } from "./executor.ts";
import type { Report } from "./report.ts";

export interface PluginCore {
  report(report: Report): Promise<void>;
}

export interface PluginContext {
  readonly core: PluginCore;
}

// Passed to an Executor plugin on every call. `conversation` exists when the plugin declares `agentProfile`: the core then
// runs the Assignment in a conversation of its own Harness and this is the plugin's only way to drive it.
export interface ExecutorContext extends PluginContext {
  readonly conversation?: ExecutorConversation;
}
