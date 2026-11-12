import { isAbsolute, join, normalize, sep } from "node:path";
import { defineExtension, section, wrapTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
  type Assignment,
  type ExecutorAgentProfile,
  type ExecutorAPI,
  type ExecutorContext,
  type ExecutorConversation,
} from "@pivot/extension-api";
import { readPrompt } from "./prompt-files.ts";
import { runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./builtin-self-check.ts";
import type { BuiltinExecutorOptions } from "./options.ts";

// The core's own Execution capability: an Executor Session in the core's Harness with the coding tools, the
// filtered shell environment (builtin-env.ts) and one work directory per Ticket. It is an ExecutorExtension without being an extension:
// nothing loads it, the core uses it when no Executor entry is configured. The host passes every path in.

const BUILTIN_EXECUTOR_NAME = "pivot.builtin-executor";
export const BUILTIN_EXTENSION_NAME = "pivot.core.builtin-executor";
// The codemode extension, installed only when the switch is on, so an off instance has no `codemode` tool at all. The
// name is the library's own: `createCodemodeExtension` names itself "codemode", and the profile must name it exactly.
const BUILTIN_CODEMODE_EXTENSION_NAME = "codemode";
export const SKILLS_SECTION_KEY = "skills";
// The Experiment's sandbox: QuickJS in a worker thread, with a 256 MB memory ceiling (Pots' choice, `.scratch/codemode`).
export const CODEMODE_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;
const BUILTIN_DEFAULT_MAX_TURNS = 120;
// The id a Ticket stores for the built-in Executor. Executor entries cannot take it (the core refuses it at creation).
export const BUILTIN_EXECUTOR_ID = "builtin";
const BUILTIN_EXECUTOR_DESCRIPTION = readPrompt("executor-description.md");

export interface BuiltinExecutor extends ExecutorAPI {
  // Resolves when no self-check loop is running. For tests and shutdown; the core does not need it.
  whenIdle(): Promise<void>;
}

// The built-in Executor runs in-process conversations, not OS panes or processes, so nothing here caps them; a very
// large number stands in for "no limit" without making `maxSessions` optional on the contract.
const BUILTIN_DEFAULT_MAX_SESSIONS = Number.POSITIVE_INFINITY;

// A path escapes the Ticket's work directory when it is absolute or normalizes outside it ("..", "a/../.."): verify-pivot
// run 20261112-130715 found the built-in Executor writing `hello.txt` into the work root because the model handed the
// write tool an absolute guess and nothing checked it against the conversation's cwd (pi-durable's own path resolution
// treats an absolute path as given, never confined to it). A relative path still resolves against cwd as before.
function escapesWorkDir(path: string): boolean {
  if (isAbsolute(path)) return true;
  const normalized = normalize(path);
  return normalized === ".." || normalized.startsWith(`..${sep}`);
}

// Refuses a write or edit whose `path` escapes the work directory, with a result the model can read and correct
// from, instead of letting it through to land wherever an absolute path happens to point. Confines the file tools only:
// `bash` has no path argument to check and is not sandboxed by this change.
export function confinedToWorkDir(tool: ToolRegistration): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      const path = (args as { path?: unknown }).path;
      if (typeof path === "string" && escapesWorkDir(path)) {
        return {
          output: [{ type: "text", text: `Refused: "${path}" is outside this Ticket's work directory. Use a path relative to it.` }],
          isError: true,
        };
      }
      return tool.execute(args, api, context);
    },
  };
}

const PROMPT = `${readPrompt("executor.md")}\n\n${SELF_CHECK_TEXT}`;

// The text the built-in Executor's agentProfile hands its conversation. Exported so an eval can measure this exact
// text, not a copy of it.
export function builtinExecutorPrompt(): string {
  return PROMPT;
}

// The built-in Executor's own file tools, built once so the wraps can name them: `wrapTool` matches a tool object, not
// a name, and the same objects go into `tools` below.
export function builtinFileTools(options: BuiltinExecutorOptions) {
  return {
    read: createReadTool(options.images === undefined ? undefined : { images: options.images }),
    write: createWriteTool(),
    edit: createEditTool(),
  };
}

// The tools and prompt sections of the built-in Executor; the Ticket's conversation selects it by name through agentProfile.
export function builtinExecutorExtension(options: BuiltinExecutorOptions): Extension {
  const tools = builtinFileTools(options);
  return defineExtension({
    name: BUILTIN_EXTENSION_NAME,
    tools: [
      // bash left the core for @pivot/tool-bash (structure 08); what remains is the file tools this Executor owns.
      tools.read,
      tools.write,
      tools.edit,
    ],
    sections: [
      section(SELF_CHECK_SECTION_KEY, () => SELF_CHECK_TEXT),
      // Rendered before every request, so a skill added while a Ticket runs reaches it at that Ticket's next request.
      ...(options.skills === undefined ? [] : [section(SKILLS_SECTION_KEY, () => options.skills!())]),
    ],
    // Writes are confined, reads are not: an absolute path in `write`/`edit` is what put a file in the work root instead
    // of the Ticket's directory (verify-pivot 20261112-130715), while reading outside it breaks nothing and a person may
    // name any file they can reach.
    wraps: [wrapTool(tools.write, confinedToWorkDir), wrapTool(tools.edit, confinedToWorkDir)],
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
    maxSessions: options.maxSessions ?? BUILTIN_DEFAULT_MAX_SESSIONS,

    agentProfile(assignment): ExecutorAgentProfile {
      return {
        // The agent entries first, so their tools keep the order the settings file declares them in and the core's own
        // bundle follows, as it did when it held them all; then whatever the operator named, then the experiment's.
        extensions: [
          ...(options.agentExtensions ?? []),
          BUILTIN_EXTENSION_NAME,
          ...(options.extensions ?? []),
          ...(options.codemode === true ? [BUILTIN_CODEMODE_EXTENSION_NAME] : []),
        ],
        prompt: builtinExecutorPrompt(),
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
