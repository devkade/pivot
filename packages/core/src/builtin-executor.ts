import { isAbsolute, join, normalize, sep } from "node:path";
import { defineExtension, section, wrapTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import {
  type Assignment,
  type ExecutorAgentProfile,
  type ExecutorAPI,
  type ExecutorContext,
  type ExecutorConversation,
} from "@pivot/extension-api";
import { startBriefText } from "./messages.ts";
import { readPrompt } from "./prompt-files.ts";
import { backoffSleep, runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./builtin-self-check.ts";
import type { BuiltinExecutorOptions } from "./options.ts";

// The core's own Execution capability: an Executor Session in the core's Harness with the coding tools, the
// filtered shell environment (builtin-env.ts) and one work directory per Ticket. It is an ExecutorExtension without being an extension:
// nothing loads it, the core uses it when no Executor entry is configured. The host passes every path in.

const BUILTIN_EXECUTOR_NAME = "pivot.builtin-executor";
export const BUILTIN_EXTENSION_NAME = "pivot.core.builtin-executor";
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

const PROMPT = `${readPrompt("executor.md")}\n\n${SELF_CHECK_TEXT}`;

// The text the built-in Executor's agentProfile hands its conversation. Exported so an eval can measure this exact
// text, not a copy of it.
export function builtinExecutorPrompt(): string {
  return PROMPT;
}

// The tools and prompt sections of the built-in Executor; the Ticket's conversation selects it by name through agentProfile.
export function builtinExecutorExtension(options: BuiltinExecutorOptions): Extension {
  return defineExtension({
    name: BUILTIN_EXTENSION_NAME,
    // The coding tools are entries now (`@pivot/coding-tools`); the core's own bundle keeps the self-check section, so a
    // Pivot with no tool entry still has an Executor and a prompt.
    sections: [section(SELF_CHECK_SECTION_KEY, () => SELF_CHECK_TEXT)],
  }) as Extension;
}


// Every extension the built-in Executor's profile names, in order: its own first, then the experiment's.
export function builtinExecutorExtensions(options: BuiltinExecutorOptions): Extension[] {
  // The coding tools and codemode are entries now (`@pivot/coding-tools`); the core's bundle is its section alone.
  return [builtinExecutorExtension(options)];
}

// allow-comment: a note that fails to load is dropped; an unreadable skills directory must not keep a Ticket from starting
async function startNotes(options: BuiltinExecutorOptions): Promise<{ readonly leads: string[]; readonly texts: string[] }> {
  const notes = await Promise.all((options.assignmentNotes ?? []).map((note) => note().catch(() => undefined)));
  const present = (value: string | undefined): value is string => value !== undefined && value.trim() !== "";
  return { leads: notes.map((note) => note?.lead).filter(present), texts: notes.map((note) => note?.text).filter(present) };
}

export function createBuiltinExecutor(options: BuiltinExecutorOptions): BuiltinExecutor {
  // The loop running per Ticket and the conversation handle it drives. A reopen in the same process (the object survives)
  // hands a new handle: the old loop is cancelled and the loop re-walked on the new one.
  // A delivery's loop takes over the Ticket's entry (the newest run is the one to watch) and keeps the Assignment number.
  type Entry = { readonly conversation: ExecutorConversation; readonly number: number; cancelled: boolean; readonly wake: AbortController };
  const running = new Map<string, Entry>();
  // allow-comment: a cancelled or stopped loop may be waiting out a provider-failure backoff; the abort ends that wait at once
  const cancel = (entry: Entry | undefined): void => {
    if (entry === undefined) return;
    entry.cancelled = true;
    entry.wake.abort();
  };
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
        // bundle follows, as it did when it held them all; then whatever the person named, then the experiment's.
        extensions: [
          ...(options.agentExtensions ?? []),
          BUILTIN_EXTENSION_NAME,
          ...(options.extensions ?? []),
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
      cancel(current);
      const entry: Entry = { conversation, number, cancelled: false, wake: new AbortController() };
      running.set(ticketId, entry);
      stopped.delete(ticketId);
      const release = () => {
        if (running.get(ticketId) === entry) running.delete(ticketId);
      };
      let run;
      try {
        // The fixed key dedupes in the core: starting again after Recovery returns the original run.
        // allow-comment: a retry may open a fresh session on this Executor, so it gets the notes too; awaited only when there are some
        const notes = assignment.reason !== "resume" && (options.assignmentNotes?.length ?? 0) > 0 ? await startNotes(options) : { leads: [], texts: [] };
        run = await conversation.submit([...notes.leads, startBriefText(assignment), ...notes.texts, SELF_CHECK_TEXT].join("\n\n"), `assign:${number}`);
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
        continueKey: (n) => `continue:${number}:${n}`,
        sleep: (ms) => (options.sleep ?? backoffSleep)(ms, entry.wake.signal),
      });
      watch(ticketId, entry, loop);
    },

    async deliver(ticketId, input, context, delivery) {
      const conversation = requireConversation(context, ticketId);
      // Steer: the follow-up joins a run that is still going. The key dedupes in the core across restarts.
      const run = await conversation.submit(input, `deliver:${delivery.key}`, { whenBusy: "steer" });
      const current = running.get(ticketId);
      cancel(current);
      const entry: Entry = { conversation, number: current?.number ?? 0, cancelled: false, wake: new AbortController() };
      running.set(ticketId, entry);
      const loop = runSelfCheck({
        ticketId,
        run,
        conversation,
        core: context.core,
        isStopped: () => entry.cancelled || stopped.has(ticketId),
        nudgeKey: (n) => `nudge:${delivery.key}:${n}`,
        continueKey: (n) => `continue:${delivery.key}:${n}`,
        sleep: (ms) => (options.sleep ?? backoffSleep)(ms, entry.wake.signal),
      });
      watch(ticketId, entry, loop);
    },

    async stop(ticketId) {
      stopped.add(ticketId);
      running.get(ticketId)?.wake.abort();
    },

    async whenIdle() {
      while (loops.size > 0) await Promise.allSettled([...loops]);
    },
  };
}
