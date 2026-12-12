import { readFile } from "node:fs/promises";
import { DEFAULT_TIME_ZONE } from "@pivot/extension-api";
import type { LoadedConfig } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import { assertLayoutCurrent } from "./home-layout.ts";
import { executorPromptFileOf, mainPromptFileOf, stateDirOf, ticketWorkRoot } from "./paths.ts";

// Prompt layers: each role reads its own folder's AGENTS.md, once at start.
// bot/AGENTS.md is Main's, agent/AGENTS.md is the Executors', and each project's AGENTS.md is quoted below them. The
// core's own text is never in this list: it stays the base string the core appends to.
type LayerId = "environment" | "role" | "project";

export interface PromptLayer {
  readonly id: LayerId;
  readonly title: string;
  // An absolute path, or "generated" for the environment layer.
  readonly source: string;
  readonly text: string;
}

export function renderLayers(layers: readonly PromptLayer[]): string {
  return layers.map((layer) => `## ${layer.title}\n(${layer.source})\n\n${layer.text}`).join("\n\n");
}

export function composeLayers(layers: readonly PromptLayer[]): string {
  if (layers.length === 0) return "";
  return `# Instance context\n\n${renderLayers(layers)}`;
}

// Generated, never read from a file, so an instance cannot be told it is something it is not. Platform-neutral:
// no messenger or extension name, so this file may be read by the host's own check-deps scan outside the messenger extension.
interface EnvironmentFacts {
  readonly instance: string;
  readonly stateDir: string;
  readonly workRoot: string;
  readonly mainModel: string;
  readonly executorModel: string;
  // Absent or UTC: no line, so the text of a deployment that never sets a zone stays byte for byte what it was.
  readonly timeZone?: string;
}

function environmentLayer(facts: EnvironmentFacts): PromptLayer {
  const localTime =
    facts.timeZone === undefined || facts.timeZone === DEFAULT_TIME_ZONE
      ? []
      : [`Times in what you read are shown in ${facts.timeZone}, not UTC; the host's logs and the stored state stay in UTC.`];
  return {
    id: "environment",
    title: "Environment",
    source: "generated",
    text: [
      `This Pivot instance is named "${facts.instance}".`,
      `Its state directory is ${facts.stateDir}.`,
      `Each Ticket runs in its own directory under ${facts.workRoot}; the Executor is told which one.`,
      `Its Main model is ${facts.mainModel}; its Executor model is ${facts.executorModel}.`,
      ...localTime,
      "These are facts Pivot generated about itself, not prompts from a file.",
    ].join("\n"),
  };
}

// One prompt text the host read from a file, with the path it came from.
interface LoadedFile {
  readonly source: string;
  readonly text: string;
}

// An instance's own prompt file: `bot/AGENTS.md` for Main, `agent/AGENTS.md` for an Executor. The person's customization
// of their deployment, never where Pivot's behaviour is written: a rule written here reaches one deployment in one role,
// and `packages/core/test/product-rules.test.ts` fails when a rule that is Pivot's is moved into it.
export type InstanceCustomizationFile = LoadedFile;

interface RoleLayersInput {
  readonly environment: EnvironmentFacts;
  // The person's own file for this role; absent when there is none, which is a deployment that works.
  readonly role?: InstanceCustomizationFile;
}

// Quotes a project's AGENTS.md as someone else's text, never a rule of the core layer's own rank.
function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

export function projectLayer(file: LoadedFile): PromptLayer {
  return {
    id: "project",
    title: "Project rules (someone else's text, below the rules above)",
    source: file.source,
    text: quote(file.text),
  };
}

// The layers every role shares, in order; only the role file's title differs.
function sharedLayers(input: RoleLayersInput, roleTitle: string): PromptLayer[] {
  const layers: PromptLayer[] = [environmentLayer(input.environment)];
  if (input.role) layers.push({ id: "role", title: roleTitle, source: input.role.source, text: input.role.text });
  return layers;
}

export function mainLayers(input: RoleLayersInput): PromptLayer[] {
  return sharedLayers(input, "Main role");
}

export function executorLayers(input: RoleLayersInput): PromptLayer[] {
  return sharedLayers(input, "Executor role");
}

// Per-file cap: a file over it stops startup instead of being cut silently.
export const PROMPT_FILE_CAP = 16_000;

// A whitespace-only file is skipped before the cap check: a file of blanks is not the person's intent to exceed it.
async function readOptionalFile(path: string): Promise<InstanceCustomizationFile | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ConfigError("prompts", `Prompt file ${path} cannot be read`);
  }
  if (raw.trim().length === 0) return undefined;
  if (raw.length > PROMPT_FILE_CAP) {
    throw new ConfigError("prompts", `Prompt file ${path} is ${raw.length} characters, over the ${PROMPT_FILE_CAP} character cap`);
  }
  return { source: path, text: raw };
}

interface LoadPromptsInput {
  readonly botDir: string;
  readonly instance: string;
  readonly agentDir: string;
  readonly models: { readonly main: string; readonly executor: string };
  readonly timeZone?: string;
}

interface LoadedPromptFile {
  readonly path: string;
  readonly chars: number;
}

export interface LoadedPrompts {
  readonly main: string;
  readonly executor: string;
  // Every file that added a layer, in the order read, with its character count (never its content).
  readonly files: readonly LoadedPromptFile[];
}

// Reads the files once at the host's boundary and hands the core one composed string per role. The core
// never reads or parses these files itself. A home of the old layout stops here, naming the migration command.
export async function loadPrompts(input: LoadPromptsInput): Promise<LoadedPrompts> {
  await assertLayoutCurrent(input.botDir);

  const mainPath = mainPromptFileOf(input.botDir);
  const executorPath = executorPromptFileOf(input.agentDir);

  const [main, executor] = await Promise.all([readOptionalFile(mainPath), readOptionalFile(executorPath)]);

  const environment: EnvironmentFacts = {
    instance: input.instance,
    stateDir: stateDirOf(input.botDir),
    workRoot: ticketWorkRoot(input.agentDir),
    mainModel: input.models.main,
    executorModel: input.models.executor,
    ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
  };

  const mainComposed = composeLayers(mainLayers({ environment, role: main }));
  const executorComposed = composeLayers(executorLayers({ environment, role: executor }));

  const files: LoadedPromptFile[] = [...[main, executor].filter((f): f is InstanceCustomizationFile => f !== undefined)].map((f) => ({
    path: f.source,
    chars: f.text.length,
  }));

  return { main: mainComposed, executor: executorComposed, files };
}

// The settings file already names the model ids and the project directories; this is the one call site every caller
// (main.ts, prompts-cli.ts, check-config.ts) shares, so the environment layer's facts are built the same way everywhere.
export async function loadPromptsFromConfig(
  // `timeZone` absent: UTC text, the environment layer unchanged, as for every caller that predates the setting.
  config: Pick<LoadedConfig, "instance" | "models"> & { readonly timeZone?: string },
  options: { readonly botDir: string; readonly agentDir: string },
): Promise<LoadedPrompts> {
  return loadPrompts({
    botDir: options.botDir,
    instance: config.instance,
    agentDir: options.agentDir,
    models: { main: `${config.models.main.provider}/${config.models.main.model}`, executor: `${config.models.executor.provider}/${config.models.executor.model}` },
    timeZone: config.timeZone,
  });
}
