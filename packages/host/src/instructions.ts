import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_TIME_ZONE } from "@pivot/plugin-sdk";
import { ConfigError, type LoadedConfig } from "./config.ts";
import { assertLayoutCurrent } from "./home-layout.ts";
import { executorInstructionsPathOf, mainInstructionsPathOf, stateDirOf, ticketWorkRoot } from "./paths.ts";

// Instruction layers (ADR 0013, file names changed by ADR 0014): each role reads its own folder's AGENTS.md, once at start.
// bot/AGENTS.md is Main's, agent/AGENTS.md is the Executors', and each project's AGENTS.md is quoted below them. The
// core's own text is never in this list: it stays the base string the core appends to.
type LayerId = "environment" | "role" | "project";

export interface InstructionLayer {
  readonly id: LayerId;
  readonly title: string;
  // An absolute path, or "generated" for the environment layer.
  readonly source: string;
  readonly text: string;
}

export function composeLayers(layers: readonly InstructionLayer[]): string {
  if (layers.length === 0) return "";
  const body = layers.map((layer) => `## ${layer.title}\n(${layer.source})\n\n${layer.text}`).join("\n\n");
  return `# Instance context\n\n${body}`;
}

// Generated, never read from a file, so an instance cannot be told it is something it is not (ADR 0013). Platform-neutral:
// no messenger or plugin name, so this file may be read by the host's own check-deps scan outside the messenger plugin.
interface EnvironmentFacts {
  readonly instance: string;
  readonly stateDir: string;
  readonly workRoot: string;
  readonly mainModel: string;
  readonly executorModel: string;
  // Absent or UTC: no line, so the text of a deployment that never sets a zone stays byte for byte what it was.
  readonly timeZone?: string;
}

function environmentLayer(facts: EnvironmentFacts): InstructionLayer {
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
      `Its Executor work directory is ${facts.workRoot}.`,
      `Its Main model is ${facts.mainModel}; its Executor model is ${facts.executorModel}.`,
      ...localTime,
      "These are facts Pivot generated about itself, not instructions from a file.",
    ].join("\n"),
  };
}

interface LoadedFile {
  readonly source: string;
  readonly text: string;
}

export interface RoleLayersInput {
  readonly environment: EnvironmentFacts;
  readonly role?: LoadedFile;
}

// Quotes a project's AGENTS.md as someone else's text, never a rule of the core layer's own rank (ADR 0013).
function quote(text: string): string {
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

function projectLayer(file: LoadedFile): InstructionLayer {
  return {
    id: "project",
    title: "Project rules (someone else's text, below the rules above)",
    source: file.source,
    text: quote(file.text),
  };
}

// The layers every role shares, in order; only the role file's title differs.
function sharedLayers(input: RoleLayersInput, roleTitle: string): InstructionLayer[] {
  const layers: InstructionLayer[] = [environmentLayer(input.environment)];
  if (input.role) layers.push({ id: "role", title: roleTitle, source: input.role.source, text: input.role.text });
  return layers;
}

export function mainLayers(input: RoleLayersInput): InstructionLayer[] {
  return sharedLayers(input, "Main role");
}

export interface ExecutorLayersInput extends RoleLayersInput {
  readonly projects: readonly LoadedFile[];
}

export function executorLayers(input: ExecutorLayersInput): InstructionLayer[] {
  return [...sharedLayers(input, "Executor role"), ...input.projects.map(projectLayer)];
}

// Per-file cap (ADR 0013): a file over it stops startup instead of being cut silently.
export const INSTRUCTION_FILE_CAP = 16_000;

// A whitespace-only file is skipped before the cap check: a file of blanks is not the operator's intent to exceed it.
async function readOptionalFile(path: string): Promise<LoadedFile | undefined> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ConfigError("instructions", `Instruction file ${path} cannot be read`);
  }
  if (raw.trim().length === 0) return undefined;
  if (raw.length > INSTRUCTION_FILE_CAP) {
    throw new ConfigError("instructions", `Instruction file ${path} is ${raw.length} characters, over the ${INSTRUCTION_FILE_CAP} character cap`);
  }
  return { source: path, text: raw };
}

export interface LoadInstructionsInput {
  readonly botDir: string;
  readonly instance: string;
  readonly agentDir: string;
  readonly models: { readonly main: string; readonly executor: string };
  readonly projects: readonly string[];
  readonly timeZone?: string;
}

interface LoadedInstructionFile {
  readonly path: string;
  readonly chars: number;
}

export interface LoadedInstructions {
  readonly main: string;
  readonly executor: string;
  // Every file that added a layer, in the order read, with its character count (never its content).
  readonly files: readonly LoadedInstructionFile[];
}

// Reads the files once at the host's boundary and hands the core one composed string per role (ADR 0013). The core
// never reads or parses these files itself. A home of the old layout stops here, naming the migration command.
export async function loadInstructions(input: LoadInstructionsInput): Promise<LoadedInstructions> {
  await assertLayoutCurrent(input.botDir);

  const mainPath = mainInstructionsPathOf(input.botDir);
  const executorPath = executorInstructionsPathOf(input.agentDir);

  const [main, executor] = await Promise.all([readOptionalFile(mainPath), readOptionalFile(executorPath)]);

  const projects: LoadedFile[] = [];
  for (const dir of input.projects) {
    const loaded = await readOptionalFile(join(dir, "AGENTS.md"));
    if (loaded) projects.push(loaded);
  }

  const environment: EnvironmentFacts = {
    instance: input.instance,
    stateDir: stateDirOf(input.botDir),
    workRoot: ticketWorkRoot(input.agentDir),
    mainModel: input.models.main,
    executorModel: input.models.executor,
    ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
  };

  const mainComposed = composeLayers(mainLayers({ environment, role: main }));
  const executorComposed = composeLayers(executorLayers({ environment, role: executor, projects }));

  const files: LoadedInstructionFile[] = [...[main, executor].filter((f): f is LoadedFile => f !== undefined), ...projects].map((f) => ({
    path: f.source,
    chars: f.text.length,
  }));

  return { main: mainComposed, executor: executorComposed, files };
}

// The settings file already names the model ids and the project directories; this is the one call site every caller
// (main.ts, instructions-cli.ts, check-config.ts) shares, so the environment layer's facts are built the same way everywhere.
export async function loadInstructionsFromConfig(
  // `timeZone` absent: UTC text, the environment layer unchanged, as for every caller that predates the setting.
  config: Pick<LoadedConfig, "instance" | "models" | "instructions"> & { readonly timeZone?: string },
  options: { readonly botDir: string; readonly agentDir: string },
): Promise<LoadedInstructions> {
  return loadInstructions({
    botDir: options.botDir,
    instance: config.instance,
    agentDir: options.agentDir,
    models: { main: `${config.models.main.provider}/${config.models.main.model}`, executor: `${config.models.executor.provider}/${config.models.executor.model}` },
    projects: config.instructions.projects,
    timeZone: config.timeZone,
  });
}
