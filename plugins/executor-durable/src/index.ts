import { join } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import { arr, int, obj, opt, str } from "@earendil-works/pi-schema";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import {
  definePivotPlugin,
  definePivotPluginDefinition,
  type Assignment,
  type ExecutorAgentProfile,
  type ExecutorContext,
  type ExecutorConversation,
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
  // The loop running per Ticket and the conversation handle it drives. A reopen in the same process (the plugin object
  // survives) hands a new handle: the old loop is cancelled and the loop re-walked on the new one.
  // A delivery's loop takes over the Ticket's entry (the newest run is the one to watch) and keeps the Assignment number.
  const running = new Map<string, { readonly conversation: ExecutorConversation; readonly number: number; cancelled: boolean }>();
  const stopped = new Set<string>();
  const loops = new Set<Promise<void>>();

  function watch(ticketId: string, entry: { cancelled: boolean }, loop: Promise<void>): void {
    loops.add(loop);
    // A loop lost in a crash is re-walked by the core's Recovery pass calling start or deliver again.
    void loop
      .catch((error: unknown) => console.error(`${PLUGIN_NAME}: self-check for Ticket ${ticketId} failed`, error))
      .finally(() => {
        loops.delete(loop);
        if (running.get(ticketId) === entry) running.delete(ticketId);
      });
  }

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
      const { ticketId, number } = assignment;
      const conversation = requireConversation(context, ticketId);
      const current = running.get(ticketId);
      // Same handle and same Assignment: already running. A higher number on the same handle is a Resume: a new Assignment.
      if (current?.conversation === conversation && current.number === number) return;
      if (current) current.cancelled = true;
      const entry = { conversation, number, cancelled: false };
      running.set(ticketId, entry);
      stopped.delete(ticketId);
      const release = () => {
        if (running.get(ticketId) === entry) running.delete(ticketId);
      };
      let run;
      try {
        // The fixed key dedupes in the core: starting again after Recovery returns the original run.
        run = await conversation.submit(assignmentInput(assignment), `assign:${number}`);
      } catch (error) {
        release();
        throw error;
      }
      const loop = runSelfCheck({
        ticketId,
        run,
        conversation,
        core: context.core,
        isStopped: () => entry.cancelled || stopped.has(ticketId),
        nudgeKey: (n) => `nudge:${number}:${n}`,
      });
      watch(ticketId, entry, loop);
    },

    async deliver(ticketId, input, context, delivery) {
      const conversation = requireConversation(context, ticketId);
      // Steer: the follow-up joins a run that is still going (figure 04). The key dedupes in the core across restarts.
      const run = await conversation.submit(input, `deliver:${delivery.key}`, { whenBusy: "steer" });
      const current = running.get(ticketId);
      if (current) current.cancelled = true;
      const entry = { conversation, number: current?.number ?? 0, cancelled: false };
      running.set(ticketId, entry);
      const loop = runSelfCheck({
        ticketId,
        run,
        conversation,
        core: context.core,
        isStopped: () => entry.cancelled || stopped.has(ticketId),
        nudgeKey: (n) => `nudge:${delivery.key}:${n}`,
      });
      watch(ticketId, entry, loop);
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

export const executorSettings = obj({
  extraEnv: opt(arr(str(), { description: "Process environment keys passed to Executor shells beyond PATH, HOME, LANG, TMPDIR." })),
  maxTurns: opt(int({ minimum: 1, description: `Turn limit of one Executor run. Default ${DEFAULT_MAX_TURNS}.` })),
});

export const pivotPlugin = definePivotPluginDefinition({
  kind: "executor",
  settingsSchema: executorSettings,
  create(settings, services) {
    const config: DurableExecutorConfig = {
      workRoot: join(services.agentDir, "work"),
      agentHome: join(services.agentDir, "home"),
      ...(settings.extraEnv !== undefined ? { extraEnv: settings.extraEnv } : {}),
      ...(settings.maxTurns !== undefined ? { maxTurns: settings.maxTurns } : {}),
    };
    return { plugin: createDurableExecutor(config), durable: durableExecutorExtension(config) };
  },
});
