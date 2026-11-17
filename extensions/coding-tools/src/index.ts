// The coding tools as one package with four entries (`.scratch/agent-entries/issues/02`, decided 2026-11-12 after reading
// Ultimate's `coding-tools`): read, write, edit and bash are always wanted together, so they share this package, while
// each is its own entry — `enabled: false` still switches one tool off without touching the others.
//
// One entry serves both roles. What differs between Main and an Executor is not the tool but where it runs: an Executor's
// conversation has the Ticket's directory as its cwd, Main's has the agent home, and writes are confined to whichever cwd
// the conversation was given (07). Main's bundle therefore gets the same objects an Executor's does.
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { defineExtension, wrapTool, type Extension, type ToolRegistration } from "@earendil-works/pi-durable";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { agentRole, definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";
import { isAbsolute, normalize, sep } from "node:path";
import { shellEnv } from "./shell-env.ts";

export { shellEnv } from "./shell-env.ts";
export type { ShellEnvConfig } from "./shell-env.ts";

export const CODING_TOOLS = ["bash", "read", "write", "edit", "codemode"] as const;
export type CodingTool = (typeof CODING_TOOLS)[number];

// codemode (`.scratch/codemode/issues/01`): the model writes a script that calls the session's own tools, and only the
// script's result comes back.
export const CODEMODE_MEMORY_LIMIT_BYTES = 512 * 1024 * 1024;

// How long one shell command may hold Main (`.scratch/main-never-blocks/issues/03`, the owner, 2026-11-16). On
// 2026-11-16 Main ran `find` over the home directory, which never returned, and a person's message and four Reports
// queued behind it for over ten minutes. Main answers people; a command that needs longer is a Ticket's work. A wall-
// clock threshold outside any Ticket period, so a duration is allowed here (AGENTS.md); Executors keep no limit.
export const MAIN_COMMAND_SECONDS = 30;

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
  extraEnv: opt(arr(str({ minLength: 1 }), { description: "Environment keys passed to shells beyond PATH, HOME, LANG and TMPDIR. bash only." })),
  inlineBudget: opt(str({ description: "codemode only: characters of tool declarations inlined into its prompt. Default 0." })),
  mainCommandSeconds: opt(
    int({
      minimum: 0,
      description: `bash only: seconds a command Main runs may hold Main before it is stopped; a longer explicit timeout is refused. 0 turns the limit off. Executors are not limited. Default ${MAIN_COMMAND_SECONDS}.`,
    }),
  ),
});
export type CodingToolSettings = Static<typeof codingToolSettings>;

// A path escapes the conversation's working directory when it is absolute or normalizes outside it ("..", "a/../.."):
// verify-pivot run 20261112-130715 found the built-in Executor writing `hello.txt` into the work root because the model
// handed the write tool an absolute guess and nothing checked it against the conversation's cwd.
function escapesCwd(path: string): boolean {
  if (isAbsolute(path)) return true;
  const normalized = normalize(path);
  return normalized === ".." || normalized.startsWith(`..${sep}`);
}

// Refuses a write or edit whose `path` escapes the working directory, with a result the model can correct from.
export function confinedToWorkDir(tool: ToolRegistration): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      const path = (args as { path?: unknown }).path;
      if (typeof path === "string" && escapesCwd(path)) {
        return {
          output: [{ type: "text", text: `Refused: "${path}" is outside this session's working directory. Use a path relative to it.` }],
          isError: true,
        };
      }
      return tool.execute(args, api, context);
    },
  };
}

// In Main only, every command gets at most `limitSeconds`: none given becomes the limit, a longer one is refused, and a
// command stopped at the limit says why. An Executor's call (or any conversation outside Pivot) passes through as is.
export function limitedInMain(tool: ToolRegistration, limitSeconds: number): ToolRegistration {
  if (limitSeconds <= 0) return tool;
  return {
    ...tool,
    async execute(args, api, context) {
      if (agentRole(await api.agent(context)) !== "main") return tool.execute(args, api, context);
      const timeout = (args as { timeout?: unknown }).timeout;
      if (typeof timeout === "number" && timeout > limitSeconds) {
        return {
          output: [{ type: "text", text: `Refused: Main's commands stop after ${limitSeconds} s. Work that takes longer belongs in a ticket: call create_ticket with a brief.` }],
          isError: true,
        };
      }
      try {
        return await tool.execute({ ...(args as object), timeout: typeof timeout === "number" ? timeout : limitSeconds }, api, context);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/timed out/.test(message)) throw error;
        throw new Error(`${message}. Main's commands stop after ${limitSeconds} s so Main can answer the next message; work that takes longer belongs in a ticket: call create_ticket with a brief.`);
      }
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

function toolFor(tool: CodingTool, settings: CodingToolSettings, agentHome: string): { readonly extension: Extension } {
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
    const bash = createBashTool({
      prepare(execution) {
        execution.inheritEnv = false;
        execution.env = shellEnv(process.env, { agentHome, ...(settings.extraEnv === undefined ? {} : { extraEnv: settings.extraEnv }) });
      },
    });
    return {
      extension: defineExtension({ name: "pivot.tool.bash", tools: [limitedInMain(bash, settings.mainCommandSeconds ?? MAIN_COMMAND_SECONDS)] }),
    };
  }
  if (tool === "read") {
    return { extension: defineExtension({ name: "pivot.tool.read", tools: [createReadTool({ images: lazyImages() })] }) };
  }
  const fileTool = tool === "write" ? createWriteTool() : createEditTool();
  // Writes are confined, reads are not: an absolute path in `write`/`edit` is what put a file in the work root instead of
  // the Ticket's directory, while reading outside it corrupts nothing and a person may name any file they can reach.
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
    const { extension } = toolFor(named as CodingTool, settings, services.agentHome);
    const agent: AgentAPI = { kind: "agent", scope: (settings.scope ?? "both") as AgentAPI["scope"], durable: extension };
    return { agent };
  },
});
