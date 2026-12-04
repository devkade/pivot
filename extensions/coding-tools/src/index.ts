// Each coding tool is its own entry, so `enabled: false` switches one off without touching the others.
//
// One entry serves both roles. What differs between Main and an Executor is not the tool but where it runs: an Executor's
// conversation has the Ticket's directory as its cwd, Main's has the agent home, and relative paths resolve there. Main's
// bundle therefore gets the same objects an Executor's does.
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { defineExtension, type Extension } from "@earendil-works/pi-durable";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { limitCommands } from "./command-limit.ts";
import { mainShell } from "./main-shell.ts";
import { shellEnv } from "./shell-env.ts";
import { createWaitForTool } from "./wait-for.ts";

export { shellEnv } from "./shell-env.ts";
export type { ShellEnvConfig } from "./shell-env.ts";

export const CODING_TOOLS = ["bash", "wait-for", "read", "write", "edit", "codemode"] as const;
export type CodingTool = (typeof CODING_TOOLS)[number];

// codemode (`.scratch/codemode/issues/01`): the model writes a script that calls the session's own tools, and only the
// script's result comes back.
export const CODEMODE_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024;

// How long one shell command may hold Main (`.scratch/main-never-blocks/issues/02`, the owner, 2026-11-16). On
// 2026-11-16 Main ran `find` over the home directory, which never returned, and a person's message and four Reports
// queued behind it for over ten minutes. Main answers people; a command that needs longer is a Ticket's work, so a
// command still running then is handed to a Ticket of its own and keeps running there. A wall-clock threshold outside
// any Ticket period, so a duration is allowed here (AGENTS.md); Executors keep no limit.
export const MAIN_COMMAND_SECONDS = 30;

// How long a shell command runs when its call sets no timeout (#322; Kade, 2026-12-04: generous, about 10–15 minutes,
// raised per call). A threshold a person thinks of in wall-clock terms; it stops one runaway command and never a
// Ticket, which goes on with the error result. Time a test run waits for the machine's slot does not count.
export const COMMAND_SECONDS = 900;

export const codingToolSettings = obj({
  tool: opt(
    oneOf(CODING_TOOLS, {
      description: `Which coding tool this entry contributes: ${CODING_TOOLS.join(", ")}. Default: the entry's own id after \`tool-\`, so \`tool-read\` needs nothing here.`,
    }),
  ),
  scope: opt(
    oneOf(["main", "executor", "both"] as const, {
      description: "Which role gets the tool: main, executor, or both. Default both; the tool behaves the same in either, only its working directory differs.",
    }),
  ),
  extraEnv: opt(arr(str({ minLength: 1 }), { description: "Environment keys passed to shells beyond PATH, HOME, LANG and TMPDIR. Used by bash and wait_for." })),
  inlineBudget: opt(str({ description: "codemode only: characters of tool declarations inlined into its prompt. Default 0." })),
  mainCommandSeconds: opt(
    int({
      minimum: 0,
      description: `bash only: seconds a command Main runs may hold Main; one still running then keeps running as a background job and moves to a ticket of its own. A longer explicit timeout is refused. 0 turns the runner off and leaves Main on the plain tool. Executors are not limited. Default ${MAIN_COMMAND_SECONDS}.`,
    }),
  ),
  commandSeconds: opt(
    int({
      minimum: 0,
      description: `bash only: seconds a shell command runs, in Main or an Executor, when its call sets no timeout; a call may set a longer one. A test run or a check counts from when it got the machine's test slot. 0: no default timeout. Default ${COMMAND_SECONDS}.`,
    }),
  ),
});
export type CodingToolSettings = Static<typeof codingToolSettings>;

/** Where a deployment's job files live. `<instance>` keeps prod and dev apart, since both share `$TMPDIR` as one user. */
export const jobsDirOf = (instance: string): string => join(tmpdir(), `pivot-${instance}`, "jobs");

function toolFor(tool: CodingTool, settings: CodingToolSettings, agentHome: string, instance: string, images: ImageProcessor | undefined): { readonly extension: Extension } {
  if (tool === "codemode") {
    const budget = settings.inlineBudget === undefined ? 0 : Number(settings.inlineBudget);
    return {
      extension: createCodemodeExtension({
        sandbox: new CodemodeSandbox({ memoryLimitBytes: CODEMODE_MEMORY_LIMIT_BYTES }),
        models: false,
        ...(Number.isFinite(budget) ? { inlineBudget: budget } : {}),
      }) as Extension,
    };
  }
  if (tool === "bash" || tool === "wait-for") {
    const env = shellEnv(process.env, { agentHome, ...(settings.extraEnv === undefined ? {} : { extraEnv: settings.extraEnv }) });
    const shell = { inheritEnv: false, env };
    if (tool === "wait-for") {
      return { extension: defineExtension({ name: "pivot.tool.wait-for", tools: [createWaitForTool(shell)] }) };
    }
    // A test suite or a check waits for the machine's one slot, whichever Ticket or session runs it (machine-slot.ts).
    const commandSeconds = (settings.commandSeconds ?? COMMAND_SECONDS) > 0 ? (settings.commandSeconds ?? COMMAND_SECONDS) : undefined;
    const bash = limitCommands(createBashTool({ prepare: (execution) => { Object.assign(execution, shell); } }), commandSeconds);
    const limitSeconds = settings.mainCommandSeconds ?? MAIN_COMMAND_SECONDS;
    const main = { limitSeconds, jobsDir: jobsDirOf(instance), env, ...(commandSeconds === undefined ? {} : { commandSeconds }) };
    const tools = limitSeconds <= 0 ? [bash] : [mainShell(bash, main)];
    return { extension: defineExtension({ name: "pivot.tool.bash", tools }) };
  }
  if (tool === "read") {
    return { extension: defineExtension({ name: "pivot.tool.read", tools: [createReadTool(images === undefined ? undefined : { images })] }) };
  }
  const fileTool = tool === "write" ? createWriteTool() : createEditTool();
  // No path limit in any role (the owner, 2026-12-04): a tool takes any path its process can reach, as bash already did.
  // A relative path resolves against the conversation's cwd; the Ticket prompt says where a Ticket's own files belong.
  return { extension: defineExtension({ name: `pivot.tool.${tool}`, tools: [fileTool] }) };
}

export const pivotExtension = definePivotExtensionDefinition<CodingToolSettings>({
  settingsSchema: codingToolSettings,
  create(settings, services) {
    const named = settings.tool ?? (services.entryId.startsWith("tool-") ? services.entryId.slice("tool-".length) : undefined);
    if (named === undefined || !(CODING_TOOLS as readonly string[]).includes(named)) {
      throw new TypeError(`@pivot/coding-tools: entry "${services.entryId}" names no tool; set settings.tool to one of ${CODING_TOOLS.join(", ")}`);
    }
    const { extension } = toolFor(named as CodingTool, settings, services.agentHome, services.instance, services.images);
    const agent: AgentAPI = { kind: "agent", scope: (settings.scope ?? "both") as AgentAPI["scope"], durable: extension };
    return { agent };
  },
});
