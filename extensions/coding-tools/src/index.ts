// Each coding tool is its own entry, so `enabled: false` switches one off without touching the others.
//
// One entry serves both roles. What differs between Main and an Executor is not the tool but where it runs: an Executor's
// conversation has the Ticket's directory as its cwd, Main's has the agent home, and Main's writes are confined to that
// cwd (07); an Executor's are not. Main's bundle therefore gets the same objects an Executor's does.
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { defineExtension, wrapTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { agentRole, definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";
import { isAbsolute, join, normalize, sep } from "node:path";
import { tmpdir } from "node:os";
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

export const codingToolSettings = obj({
  tool: opt(
    oneOf(CODING_TOOLS, {
      description: `Which coding tool this entry contributes: ${CODING_TOOLS.join(", ")}. Default: the entry's own id after \`tool-\`, so \`tool-read\` needs nothing here.`,
    }),
  ),
  scope: opt(
    oneOf(["main", "executor", "both"] as const, {
      description: "Which role gets the tool: main, executor, or both. Default both; the tool behaves the same in either except that Main's write and edit stay inside its working directory.",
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
});
export type CodingToolSettings = Static<typeof codingToolSettings>;

// Reject absolute paths and paths that normalize outside the conversation's cwd. An unchecked absolute write once
// landed in the shared work root rather than the Ticket's own directory.
function escapesCwd(path: string): boolean {
  if (isAbsolute(path)) return true;
  const normalized = normalize(path);
  return normalized === ".." || normalized.startsWith(`..${sep}`);
}

// Refuses a write or edit whose `path` escapes the working directory, with a result the model can correct from, except
// in an Executor: its work edits worktrees and config outside its Ticket, and its bash reaches them anyway.
export function confinedToWorkDir(tool: ToolRegistration): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      const path = (args as { path?: unknown }).path;
      if (typeof path === "string" && escapesCwd(path) && agentRole(await api.agent(context)) !== "executor") {
        return {
          output: [{ type: "text", text: `Refused: "${path}" is outside this session's working directory. Use a path relative to it.` }],
          isError: true,
        };
      }
      return tool.execute(args, api, context);
    },
  };
}


// Photon's WebAssembly is created on the first image, not when the entry is built: `create` is synchronous, and a session
// that never reads an image should not pay for it (issue 07's note in the structure sketch).
let processor: Promise<ImageProcessor | undefined> | undefined;
function lazyImages(): ImageProcessor {
  return {
    async prepare(bytes, mimeType, limits) {
      processor ??= createNodePhotonImages().catch(() => undefined);
      const images = await processor;
      return images === undefined ? undefined : images.prepare(bytes, mimeType, limits);
    },
  };
}

/** Where a deployment's job files live. `<instance>` keeps prod and dev apart, since both share `$TMPDIR` as one user. */
export const jobsDirOf = (instance: string): string => join(tmpdir(), `pivot-${instance}`, "jobs");

function toolFor(tool: CodingTool, settings: CodingToolSettings, agentHome: string, instance: string): { readonly extension: Extension } {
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
    const bash = createBashTool({ prepare: (execution) => { Object.assign(execution, shell); } });
    const limitSeconds = settings.mainCommandSeconds ?? MAIN_COMMAND_SECONDS;
    const tools = limitSeconds <= 0 ? [bash] : [mainShell(bash, { limitSeconds, jobsDir: jobsDirOf(instance), env })];
    return { extension: defineExtension({ name: "pivot.tool.bash", tools }) };
  }
  if (tool === "read") {
    return { extension: defineExtension({ name: "pivot.tool.read", tools: [createReadTool({ images: lazyImages() })] }) };
  }
  const fileTool = tool === "write" ? createWriteTool() : createEditTool();
  // Main's writes are confined, reads are not: reading outside corrupts nothing and a person may name any file they can
  // reach. An Executor's are not either; the Ticket prompt still tells it where its own files belong.
  return {
    extension: defineExtension({ name: `pivot.tool.${tool}`, tools: [fileTool], wraps: [wrapTool(fileTool, confinedToWorkDir)] }),
  };
}

export const pivotExtension = definePivotExtensionDefinition<CodingToolSettings>({
  settingsSchema: codingToolSettings,
  create(settings, services) {
    const named = settings.tool ?? (services.entryId.startsWith("tool-") ? services.entryId.slice("tool-".length) : undefined);
    if (named === undefined || !(CODING_TOOLS as readonly string[]).includes(named)) {
      throw new TypeError(`@pivot/coding-tools: entry "${services.entryId}" names no tool; set settings.tool to one of ${CODING_TOOLS.join(", ")}`);
    }
    const { extension } = toolFor(named as CodingTool, settings, services.agentHome, services.instance);
    const agent: AgentAPI = { kind: "agent", scope: (settings.scope ?? "both") as AgentAPI["scope"], durable: extension };
    return { agent };
  },
});
