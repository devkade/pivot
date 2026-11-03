import { createHash } from "node:crypto";
import { join } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import {
  definePivotPlugin,
  type Assignment,
  type ExecutorAgentProfile,
  type ExecutorContext,
  type ExecutorPlugin,
} from "@pivot/plugin-sdk";
import { definePivotPluginFacet } from "@pivot/plugin-sdk/chord";
import { shellEnv } from "./env.ts";
import { runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./self-check.ts";

export { BASE_ENV_KEYS, shellEnv, type ShellEnvConfig } from "./env.ts";
export { MAX_NUDGES, NUDGE_TEXT, runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./self-check.ts";

export const PLUGIN_NAME = "@pivot/plugin-executor-durable";
export const EXTENSION_NAME = "pivot.executor.durable";
export const DEFAULT_MAX_TURNS = 40;

export interface DurableExecutorConfig {
  // Each Ticket works in <workRoot>/<ticketId>.
  readonly workRoot: string;
  // HOME of every Executor shell (ADR 0008).
  readonly agentHome: string;
  // Process environment keys passed to shells beyond PATH, HOME, LANG, TMPDIR.
  readonly extraEnv?: readonly string[];
  readonly maxTurns?: number;
}

export interface DurableExecutor extends ExecutorPlugin {
  // Resolves when no self-check loop is running. For tests and shutdown; the core does not need it.
  whenIdle(): Promise<void>;
}

const INSTRUCTIONS = [
  "You are a Pivot Executor Session. You do the work of one Ticket in your working directory with the shell and file tools.",
  "The person reads only what you send through the `report` tool.",
  "",
  SELF_CHECK_TEXT,
].join("\n");

// The plugin's tools and prompt sections. The executor conversation selects it by name through agentProfile.
export function durableExecutorExtension(config: DurableExecutorConfig): Extension {
  return defineExtension({
    name: EXTENSION_NAME,
    tools: [
      createBashTool({
        prepare(execution) {
          execution.inheritEnv = false;
          execution.env = shellEnv(process.env, config);
        },
      }),
      createReadTool(),
      createWriteTool(),
      createEditTool(),
    ],
    sections: [section(SELF_CHECK_SECTION_KEY, () => SELF_CHECK_TEXT)],
  }) as Extension;
}

function assignmentInput(assignment: Assignment): string {
  return `${assignment.brief}\n\n${SELF_CHECK_TEXT}`;
}

export function createDurableExecutor(config: DurableExecutorConfig): DurableExecutor {
  const startedKeys = new Set<string>();
  const stopped = new Set<string>();
  const loops = new Set<Promise<void>>();

  function requireConversation(context: ExecutorContext, ticketId: string) {
    if (!context.conversation) {
      throw new Error(`${PLUGIN_NAME}: no executor conversation for Ticket ${ticketId}; the core must apply agentProfile`);
    }
    return context.conversation;
  }

  return definePivotPlugin({
    kind: "executor",
    name: PLUGIN_NAME,

    agentProfile(assignment): ExecutorAgentProfile {
      return {
        extensions: [EXTENSION_NAME],
        instructions: INSTRUCTIONS,
        workDir: join(config.workRoot, assignment.ticketId),
        maxTurns: config.maxTurns ?? DEFAULT_MAX_TURNS,
      };
    },

    async start(assignment, context) {
      const { ticketId } = assignment;
      const key = `${ticketId}:${assignment.reason}:${assignment.brief}`;
      if (startedKeys.has(key)) return;
      const conversation = requireConversation(context, ticketId);
      startedKeys.add(key);
      stopped.delete(ticketId);
      const run = await conversation.submit(assignmentInput(assignment), "assign:1");
      const loop = runSelfCheck({ ticketId, run, conversation, core: context.core, isStopped: () => stopped.has(ticketId) });
      loops.add(loop);
      // The loop is in memory (contract section 2, S1a limit): a failure here leaves the Ticket open until S2 Recovery.
      void loop
        .catch((error: unknown) => console.error(`${PLUGIN_NAME}: self-check for Ticket ${ticketId} failed`, error))
        .finally(() => loops.delete(loop));
    },

    async deliver(ticketId, input, context) {
      const conversation = requireConversation(context, ticketId);
      const hash = createHash("sha256").update(input).digest("hex").slice(0, 16);
      await conversation.submit(input, `deliver:${hash}`);
    },

    async stop(ticketId) {
      stopped.add(ticketId);
    },

    async whenIdle() {
      while (loops.size > 0) await Promise.allSettled([...loops]);
    },
  });
}

export function durableExecutorFacet(config: DurableExecutorConfig) {
  return definePivotPluginFacet(createDurableExecutor(config), { durable: durableExecutorExtension(config) });
}
