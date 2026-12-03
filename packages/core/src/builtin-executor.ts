import { join } from "node:path";
import { defineExtension, section, type Extension } from "@earendil-works/pi-durable";
import type {
  Assignment,
  ExecutorAgentProfile,
  ExecutorAPI,
  ExecutorContext,
  ExecutorConversation,
  ExecutorRun,
} from "@pivot/extension-api";
import { readPrompt, readSections } from "./prompt-files.ts";
import { runSelfCheck, SELF_CHECK_SECTION_KEY, SELF_CHECK_TEXT } from "./builtin-self-check.ts";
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

// pi-coding-agent 1.7.0's default prompt in Pivot's name: its preamble, a one-line snippet per tool and that tool's
// guidelines, for the coding tools this conversation is offered (prompts/executor-tools.md: first line the snippet, the
// rest guidelines). Pi's "Use bash for file operations like ls, rg, find" and its harness-docs section are left out: the
// first pulls file work back to the shell, the second describes pi, not Pivot.
const TOOL_TEXT = readSections("executor-tools.md");
const textOf = (key: string): string => {
  const text = TOOL_TEXT[key];
  if (text === undefined) throw new Error(`executor-tools.md has no section "${key}"`);
  return text;
};
const PREAMBLE = textOf("preamble");
// In pi's order, each coding tool's snippet and guidelines.
const TOOL_GUIDES = (["read", "bash", "edit", "write"] as const).map((name) => {
  const [snippet = "", ...guidelines] = textOf(name).split("\n");
  return { name, snippet, guidelines };
});
type ToolNames = { readonly agent: { readonly tools?: readonly { readonly name: string }[] } };
const offered = (input: ToolNames) => {
  const names = new Set((input.agent.tools ?? []).map((tool) => tool.name));
  return TOOL_GUIDES.filter(({ name }) => names.has(name));
};
const toolSections = [
  section("preamble", () => PREAMBLE, { tag: false }),
  section("tools", (input: ToolNames) => {
    const tools = offered(input);
    return tools.length === 0 ? undefined : tools.map(({ name, snippet }) => `- ${name}: ${snippet}`).join("\n");
  }),
  section("rules", (input: ToolNames) => {
    const rules = offered(input).flatMap(({ guidelines }) => guidelines);
    return rules.length === 0 ? undefined : rules.map((rule) => `- ${rule}`).join("\n");
  }),
];

// The tools and prompt sections of the built-in Executor; the Ticket's conversation selects it by name through agentProfile.
export function builtinExecutorExtension(): Extension {
  return defineExtension({
    name: BUILTIN_EXTENSION_NAME,
    // The coding tools are entries now (`@pivot/coding-tools`); the core's own bundle keeps the self-check section, so a
    // Pivot with no tool entry still has an Executor and a prompt.
    sections: [...toolSections, section(SELF_CHECK_SECTION_KEY, () => SELF_CHECK_TEXT)],
  }) as Extension;
}


// Every extension the built-in Executor's profile names, in order: its own first, then the experiment's.
export function builtinExecutorExtensions(): Extension[] {
  // The coding tools and codemode are entries now (`@pivot/coding-tools`); the core's bundle is its section alone.
  return [builtinExecutorExtension()];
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
      if (current) current.cancelled = true;
      const entry = { conversation, number, cancelled: false };
      running.set(ticketId, entry);
      stopped.delete(ticketId);
      const release = () => {
        if (running.get(ticketId) === entry) running.delete(ticketId);
      };
      let run: ExecutorRun;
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
        continueKey: (n) => `continue:${number}:${n}`,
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
        continueKey: (n) => `continue:${delivery.key}:${n}`,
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
