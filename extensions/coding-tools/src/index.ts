// The coding tools as one package with four entries (`.scratch/agent-entries/issues/02`, decided 2026-11-12 after reading
// Ultimate's `coding-tools`): read, write, edit and bash are always wanted together, so they share this package, while
// each is its own entry — `enabled: false` still switches one tool off without touching the others.
//
// One entry serves both roles. What differs between Main and an Executor is not the tool but where it runs: an Executor's
// conversation has the Ticket's directory as its cwd, Main's has the agent home, and writes are confined to whichever cwd
// the conversation was given (07). Main's bundle therefore gets the same objects an Executor's does.
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { defineExtension, type Extension } from "@earendil-works/pi-durable";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { arr, int, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type AgentAPI } from "@pivot/extension-api";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mainReadOnly, withCommandTimeout } from "./command-guards.ts";
import { mainShell } from "./main-shell.ts";
import { shellEnv } from "./shell-env.ts";

export { MAIN_READ_ONLY_REFUSAL, isReadOnlyCommand, mainReadOnly, withCommandTimeout } from "./command-guards.ts";
export { shellEnv } from "./shell-env.ts";
export type { ShellEnvConfig } from "./shell-env.ts";

export const CODING_TOOLS = ["bash", "read", "write", "edit", "codemode"] as const;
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

// allow-comment: a timeout duration inside a Ticket period, allowed by the owner (2026-11-26) after a bench command hung for hours
export const COMMAND_TIMEOUT_SECONDS = 1800;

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
      description: `bash only: seconds a command Main runs may hold Main; one still running then keeps running as a background job and moves to a ticket of its own. A longer explicit timeout is refused. 0 turns the runner off and leaves Main on the plain tool. Executors are not limited. Default ${MAIN_COMMAND_SECONDS}.`,
    }),
  ),
  executorCommandSeconds: opt(
    int({
      minimum: 0,
      description: `bash only: seconds one command an Executor runs may take; one still running then stops, keeping its output, and the result says how to run a long job instead. 0 leaves commands with no default timeout. Default ${COMMAND_TIMEOUT_SECONDS}.`,
    }),
  ),
  mainAccess: opt(
    oneOf(["read-only", "full"] as const, {
      description:
        'bash, write and edit: "read-only" lets Main only inspect (allowlisted read-only commands such as ls, cat, grep, find; no git) and refuses write and edit, pointing the work at a ticket; "full" leaves Main\'s tools as they were. Default "read-only".',
    }),
  ),
});
export type CodingToolSettings = Static<typeof codingToolSettings>;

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
  if (tool === "bash") {
    const env = shellEnv(process.env, { agentHome, ...(settings.extraEnv === undefined ? {} : { extraEnv: settings.extraEnv }) });
    const bash = createBashTool({
      prepare(execution) {
        execution.inheritEnv = false;
        execution.env = env;
      },
    });
    // allow-comment: the read-only guard is outermost so a refused command never reaches Main's runner
    let guarded = withCommandTimeout(bash, settings.executorCommandSeconds ?? COMMAND_TIMEOUT_SECONDS);
    const limitSeconds = settings.mainCommandSeconds ?? MAIN_COMMAND_SECONDS;
    if (limitSeconds > 0) guarded = mainShell(guarded, { limitSeconds, jobsDir: jobsDirOf(instance), env });
    if ((settings.mainAccess ?? "read-only") === "read-only") guarded = mainReadOnly(guarded);
    return { extension: defineExtension({ name: "pivot.tool.bash", tools: [guarded] }) };
  }
  if (tool === "read") {
    return { extension: defineExtension({ name: "pivot.tool.read", tools: [createReadTool({ images: lazyImages() })] }) };
  }
  const fileTool = tool === "write" ? createWriteTool() : createEditTool();
  // Writes take any path, as bash already does: a Ticket's work can live outside its directory (the bench's /app, a
  // person's repository), and refusing an absolute path there only cost turns (stab-r5-navidrome refused /app/server/...).
  return {
    extension: defineExtension({ name: `pivot.tool.${tool}`, tools: [(settings.mainAccess ?? "read-only") === "read-only" ? mainReadOnly(fileTool) : fileTool] }),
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
