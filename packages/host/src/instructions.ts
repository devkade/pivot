import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError, type LoadedConfig } from "./config.ts";

// Instruction layers (ADR 0013): the host reads SOUL.md, MAIN.md, EXECUTOR.md and each project's AGENTS.md once at
// start, composes them, and hands the core one string per role. The core's own text is never in this list: it stays
// the base string the core appends to.
export type LayerId = "environment" | "soul" | "role" | "project";

export interface InstructionLayer {
  readonly id: LayerId;
  readonly title: string;
  // An absolute path, or "generated" for the environment layer.
  readonly source: string;
  readonly text: string;
}

// Pure: empty list -> "", otherwise every layer rendered under one leading heading, joined by a blank line.
export function composeLayers(layers: readonly InstructionLayer[]): string {
  if (layers.length === 0) return "";
  const body = layers.map((layer) => `## ${layer.title}\n(${layer.source})\n\n${layer.text}`).join("\n\n");
  return `# Instance context\n\n${body}`;
}

// Generated, never read from a file, so an instance cannot be told it is something it is not (ADR 0013). Platform-neutral:
// no messenger or plugin name, so this file may be read by the host's own check-deps scan outside the messenger plugin.
export interface EnvironmentFacts {
  readonly instance: string;
  readonly botDir: string;
  readonly workRoot: string;
  readonly mainModel: string;
  readonly executorModel: string;
}

function environmentLayer(facts: EnvironmentFacts): InstructionLayer {
  return {
    id: "environment",
    title: "Environment",
    source: "generated",
    text: [
      `This Pivot instance is named "${facts.instance}".`,
      `Its state directory is ${facts.botDir}.`,
      `Its Executor work directory is ${facts.workRoot}.`,
      `Its Main model is ${facts.mainModel}; its Executor model is ${facts.executorModel}.`,
      "These are facts Pivot generated about itself, not instructions from a file.",
    ].join("\n"),
  };
}

export interface LoadedFile {
  readonly source: string;
  readonly text: string;
}

export interface RoleLayersInput {
  readonly environment: EnvironmentFacts;
  readonly soul?: LoadedFile;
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
    title: `Project rules from ${file.source} (someone else's text, below the rules above)`,
    source: file.source,
    text: quote(file.text),
  };
}

function withOptional(layers: readonly (InstructionLayer | undefined)[]): InstructionLayer[] {
  return layers.filter((layer): layer is InstructionLayer => layer !== undefined);
}

export function mainLayers(input: RoleLayersInput): InstructionLayer[] {
  return withOptional([
    environmentLayer(input.environment),
    input.soul && { id: "soul", title: "Soul", source: input.soul.source, text: input.soul.text },
    input.role && { id: "role", title: "Main role", source: input.role.source, text: input.role.text },
  ]);
}

export interface ExecutorLayersInput extends RoleLayersInput {
  readonly projects: readonly LoadedFile[];
}

export function executorLayers(input: ExecutorLayersInput): InstructionLayer[] {
  return withOptional([
    environmentLayer(input.environment),
    input.soul && { id: "soul", title: "Soul", source: input.soul.source, text: input.soul.text },
    input.role && { id: "role", title: "Executor role", source: input.role.source, text: input.role.text },
    ...input.projects.map(projectLayer),
  ]);
}

// Per-file cap (ADR 0013): a file over it stops startup instead of being cut silently.
export const INSTRUCTION_FILE_CAP = 16_000;

// Missing: no layer. Whitespace-only: no layer. Over the cap: a ConfigError naming the file and the cap. Any other read
// error (for example a directory where a file is expected): a ConfigError naming the file.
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
}

export interface LoadedInstructionFile {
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
// never reads or parses these files itself.
export async function loadInstructions(input: LoadInstructionsInput): Promise<LoadedInstructions> {
  const soulPath = join(input.botDir, "SOUL.md");
  const mainPath = join(input.botDir, "MAIN.md");
  const executorPath = join(input.botDir, "EXECUTOR.md");

  const [soul, main, executor] = await Promise.all([readOptionalFile(soulPath), readOptionalFile(mainPath), readOptionalFile(executorPath)]);

  const projects: LoadedFile[] = [];
  for (const dir of input.projects) {
    const loaded = await readOptionalFile(join(dir, "AGENTS.md"));
    if (loaded) projects.push(loaded);
  }

  const environment: EnvironmentFacts = {
    instance: input.instance,
    botDir: input.botDir,
    workRoot: join(input.agentDir, "work"),
    mainModel: input.models.main,
    executorModel: input.models.executor,
  };

  const mainComposed = composeLayers(mainLayers({ environment, soul, role: main }));
  const executorComposed = composeLayers(executorLayers({ environment, soul, role: executor, projects }));

  const files: LoadedInstructionFile[] = [...[soul, main, executor].filter((f): f is LoadedFile => f !== undefined), ...projects].map((f) => ({
    path: f.source,
    chars: f.text.length,
  }));

  return { main: mainComposed, executor: executorComposed, files };
}

// The settings file already names the model ids and the project directories; this is the one call site every caller
// (main.ts, instructions-cli.ts, check-config.ts) shares, so the environment layer's facts are built the same way everywhere.
export async function loadInstructionsFromConfig(
  config: Pick<LoadedConfig, "instance" | "models" | "instructions">,
  options: { readonly botDir: string; readonly agentDir: string },
): Promise<LoadedInstructions> {
  return loadInstructions({
    botDir: options.botDir,
    instance: config.instance,
    agentDir: options.agentDir,
    models: { main: `${config.models.main.provider}/${config.models.main.model}`, executor: `${config.models.executor.provider}/${config.models.executor.model}` },
    projects: config.instructions.projects,
  });
}
