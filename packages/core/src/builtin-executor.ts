import { join } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  type Assignment,
  type ExecutorAgentProfile,
  type ExecutorContext,
  type ExecutorConversation,
  type ExecutorPlugin,
} from "@pivot/plugin-sdk";
import { shellEnv } from "./builtin-env.ts";
import { readInstruction } from "./instruction-files.ts";
import { runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./builtin-self-check.ts";
import type { BuiltinExecutorOptions } from "./options.ts";

// The core's own Execution capability (ADR 0011): an Executor Session in the core's Harness with the coding tools, the
// filtered shell environment of ADR 0008 and one work directory per Ticket. It is an ExecutorPlugin without being a plugin:
// nothing loads it, the core uses it when no Executor entry is configured. The host passes every path in.

export const BUILTIN_EXECUTOR_NAME = "pivot.builtin-executor";
export const BUILTIN_EXTENSION_NAME = "pivot.core.builtin-executor";
// The codemode extension, installed only when the switch is on, so an off instance has no `codemode` tool at all. The
// name is the library's own: `createCodemodeExtension` names itself "codemode", and the profile must name it exactly.
export const BUILTIN_CODEMODE_EXTENSION_NAME = "codemode";
export const SKILLS_SECTION_KEY = "skills";
// The Experiment's sandbox: QuickJS in a worker thread, with a 256 MB memory ceiling (Pots' choice, `.scratch/codemode`).
export const CODEMODE_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
export const BUILTIN_DEFAULT_MAX_TURNS = 120;
// The id a Ticket stores for the built-in Executor. Executor entries cannot take it (the core refuses it at creation).
export const BUILTIN_EXECUTOR_ID = "builtin";
export const BUILTIN_EXECUTOR_DESCRIPTION =
  "Pivot's own coding Executor: a model session with a shell and file tools in a work directory of its own per Ticket. Good for general software and file work that needs no outside agent.";

export interface BuiltinExecutor extends ExecutorPlugin {
  // Resolves when no self-check loop is running. For tests and shutdown; the core does not need it.
  whenIdle(): Promise<void>;
}

const INSTRUCTIONS = `${readInstruction("executor.md")}\n\n${SELF_CHECK_TEXT}`;

// F5b (.re0/iteration/v3-superagent-fanout/ab-real-wording.md): with `routing.fanout` on, the real Executor model
// absorbed every cancel and thanks-or-status follow-up because the only handback framing it saw read as a topic
// test ("not part of this ticket's work"), and those follow-ups are plainly about the Ticket even though only Main
// can act on them. Naming the four categories directly reached 24/24 correct on that measurement's fixture
// Executor. Appended only when fanout is on; off, INSTRUCTIONS is unchanged, byte for byte (ADR 0002).
export const FANOUT_HANDBACK_SENTENCE = readInstruction("fanout-handback.md");

// The text the built-in Executor's agentProfile hands its conversation. Exported so an eval can measure this exact
// text, not a copy of it.
export function builtinExecutorInstructions(fanout: boolean): string {
  return fanout ? `${INSTRUCTIONS}\n${FANOUT_HANDBACK_SENTENCE}` : INSTRUCTIONS;
}

// The tools and prompt sections of the built-in Executor; the Ticket's conversation selects it by name through agentProfile.
export function builtinExecutorExtension(options: BuiltinExecutorOptions): Extension {
  return defineExtension({
    name: BUILTIN_EXTENSION_NAME,
    tools: [
      createBashTool({
        prepare(execution) {
          execution.inheritEnv = false;
          execution.env = shellEnv(process.env, options);
        },
      }),
      // With the host's image processor, a large screenshot reaches the model at a size it accepts (issue 02).
      createReadTool(options.images === undefined ? undefined : { images: options.images }),
      createWriteTool(),
      createEditTool(),
    ],
    sections: [
      section(SELF_CHECK_SECTION_KEY, () => SELF_CHECK_TEXT),
      // Rendered before every request, so a skill added while a Ticket runs reaches it at that Ticket's next request.
      ...(options.skills === undefined ? [] : [section(SKILLS_SECTION_KEY, () => options.skills!())]),
    ],
  }) as Extension;
}

// codemode (`.scratch/codemode/issues/01`): the model writes a script that calls the session's own tools, and only the
// script's result comes back. It is a separate extension with a separate tool, so installing it cannot change the tool
// list or prompt of an instance with the switch off.
export function builtinCodemodeExtension(options: { readonly inlineBudget?: number } = {}): Extension {
  return createCodemodeExtension({
    sandbox: new CodemodeSandbox({ memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES }),
    models: false,
    ...(options.inlineBudget === undefined ? {} : { inlineBudget: options.inlineBudget }),
  });
}

// Every extension the built-in Executor's profile names, in order: its own first, then the experiment's.
export function builtinExecutorExtensions(options: BuiltinExecutorOptions): Extension[] {
  return [
    builtinExecutorExtension(options),
    ...(options.codemode === true ? [builtinCodemodeExtension({ ...(options.codemodeInlineBudget === undefined ? {} : { inlineBudget: options.codemodeInlineBudget }) })] : []),
  ];
}

function assignmentInput(assignment: Assignment): string {
  return `${assignment.brief}\n\n${SELF_CHECK_TEXT}`;
}

export function createBuiltinExecutor(options: BuiltinExecutorOptions): BuiltinExecutor {
  // The loop running per Ticket and the conversation handle it drives. A reopen in the same process (the object survives)
  // hands a new handle: the old loop is cancelled and the loop re-walked on the new one.
  // A delivery's loop takes over the Ticket's entry (the newest run is the one to watch) and keeps the Assignment number.
  const running = new Map<string, { readonly conversation: ExecutorConversation; readonly number: number; cancelled: boolean }>();
  const stopped = new Set<string>();
  const loops = new Set<Promise<void>>();

  function watch(ticketId: string, entry: { cancelled: boolean }, loop: Promise<void>): void {
    loops.add(loop);
    // A loop lost in a crash is re-walked by the core's Recovery pass calling start or deliver again.
    void loop
      .catch((error: unknown) => console.error(`${BUILTIN_EXECUTOR_NAME}: self-check for Ticket ${ticketId} failed`, error))
      .finally(() => {
        loops.delete(loop);
        if (running.get(ticketId) === entry) running.delete(ticketId);
      });
  }

  function requireConversation(context: ExecutorContext, ticketId: string) {
    if (!context.conversation) {
      throw new Error(`${BUILTIN_EXECUTOR_NAME}: no executor conversation for Ticket ${ticketId}; the core must apply agentProfile`);
    }
    return context.conversation;
  }

  return {
    kind: "executor",
    name: BUILTIN_EXECUTOR_NAME,
    description: BUILTIN_EXECUTOR_DESCRIPTION,

    agentProfile(assignment): ExecutorAgentProfile {
      return {
        // The built-in one first, then whatever the operator named, then the experiment's.
        extensions: [
          BUILTIN_EXTENSION_NAME,
          ...(options.extensions ?? []),
          ...(options.codemode === true ? [BUILTIN_CODEMODE_EXTENSION_NAME] : []),
        ],
        instructions: builtinExecutorInstructions(options.fanout === true),
        workDir: join(options.workRoot, assignment.ticketId),
        maxTurns: options.maxTurns ?? BUILTIN_DEFAULT_MAX_TURNS,
        ...(options.thinkingLevel === undefined ? {} : { thinkingLevel: options.thinkingLevel }),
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
      // Steer: the follow-up joins a run that is still going. The key dedupes in the core across restarts.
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
  };
}
