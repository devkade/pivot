// Each coding tool is its own entry, so `enabled: false` switches one off without touching the others.
//
// One entry serves both roles, with one implementation and one behaviour (AGENTS.md). What differs between Main and an
// Executor is not the tool but where it runs: an Executor's conversation has the Ticket's directory as its cwd, Main's
// has the agent home, and relative paths resolve there; a job a shell command leaves behind belongs to Main or to the
// Executor's Ticket. Main's bundle therefore gets the same objects an Executor's does.
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { defineExtension, type Extension } from "@earendil-works/pi-durable";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { plainBash, shellRunner } from "./shell-runner.ts";
import { shellEnv } from "./shell-env.ts";

export { shellEnv } from "./shell-env.ts";
export type { ShellEnvConfig } from "./shell-env.ts";

export const CODING_TOOLS = ["bash", "read", "write", "edit", "codemode"] as const;
type CodingTool = (typeof CODING_TOOLS)[number];

// codemode (`.scratch/codemode/issues/01`): the model writes a script that calls the session's own tools, and only the
// script's result comes back.
const CODEMODE_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024;

// How long one shell command may hold its call before it moves to the background, in either role (60 s). On
// 2026-11-16 Main ran `find` over the home directory, which never returned, and a person's message and four Reports
// queued behind it for over ten minutes; on 2026-12-04 an Executor's `grep -r` held its Ticket for 36 minutes. A
// threshold a person thinks of in wall-clock terms, so a duration is allowed here (AGENTS.md); it never ends a command.
export const BACKGROUND_SECONDS = 60;

const codingToolSettings = obj({
  tool: opt(
    oneOf(CODING_TOOLS, {
      description: `Which coding tool this entry contributes: ${CODING_TOOLS.join(", ")}. Default: the entry's own id after \`tool-\`, so \`tool-read\` needs nothing here.`,
    }),
  ),
  scope: opt(
    oneOf(["main", "executor", "both"] as const, {
      default: "both",
      description: "Which role gets the tool: main, executor, or both. Default both; the tool behaves the same in either, only its working directory differs.",
    }),
  ),
  extraEnv: opt(arr(str({ minLength: 1 }), { description: "Environment keys passed to shells beyond PATH, HOME, LANG and TMPDIR. Used by bash." })),
  inlineBudget: opt(str({ description: "codemode only: characters of tool declarations inlined into its prompt. Default 0." })),
  backgroundSeconds: opt(
    int({
      minimum: 0,
      description: `bash only: seconds a shell command may hold its call, in Main or an Executor; one still running then keeps running as a background job, with its timeout, and its result arrives as a message. 0 turns the runner off and leaves both roles on the plain tool, with no default timeout. Default ${BACKGROUND_SECONDS}.`,
    }),
  ),
});
type CodingToolSettings = Static<typeof codingToolSettings>;

/** Where a deployment's job files live. `<instance>` keeps prod and dev apart, since both share `$TMPDIR` as one user. */
export const jobsDirOf = (instance: string): string => join(tmpdir(), `pivot-${instance}`, "jobs");

// Only the bash tool runs commands, and only it takes the shell environment. codemode is handed no environment of its
// own: a script in it calls `tools.bash(...)`, which is this same tool, so the store reaches its shells too.

function toolFor(
  tool: CodingTool,
  settings: CodingToolSettings,
  agentHome: string,
  pnpmStoreDir: string | undefined,
  instance: string,
  images: ImageProcessor | undefined,
): { readonly extension: Extension } {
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
  if (tool === "bash") {
    const env = shellEnv(process.env, {
      agentHome,
      ...(pnpmStoreDir === undefined ? {} : { pnpmStoreDir }),
      ...(settings.extraEnv === undefined ? {} : { extraEnv: settings.extraEnv }),
    });
    const shell = { inheritEnv: false, env };
    const bash = plainBash(createBashTool({ prepare: (execution) => { Object.assign(execution, shell); } }));
    const backgroundSeconds = settings.backgroundSeconds ?? BACKGROUND_SECONDS;
    const tools = backgroundSeconds <= 0 ? [bash] : [shellRunner(bash, { backgroundSeconds, jobsDir: jobsDirOf(instance), env })];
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
    const { extension } = toolFor(named as CodingTool, settings, services.agentHome, services.pnpmStoreDir, services.instance, services.images);
    const agent: AgentAPI = { kind: "agent", scope: (settings.scope ?? "both") as AgentAPI["scope"], durable: extension };
    return { agent };
  },
});
