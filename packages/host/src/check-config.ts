import { access } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { DEFAULT_TIME_ZONE, entryId, PersonError, systemClock, type HostServices } from "@pivot/extension-api";
import { configPath, loadPivotConfig, type LoadedConfig, type LoadedEntry } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import { loadPromptsFromConfig } from "./prompts.ts";
import { buildModels, openPiModels, type PiModelPaths } from "./models.ts";
import { agentHomeOf, AGENT_DIR, BOT_DIR, executorSkillsDirOf } from "./paths.ts";

export interface CheckLine {
  readonly ok: boolean;
  readonly text: string;
}

export interface CheckConfigOptions {
  readonly configPath?: string;
  // Pi's auth.json and models.json; unset, Pi's own.
  readonly pi?: PiModelPaths;
  readonly agentDir?: string;
  readonly botDir?: string;
  readonly importPackage?: (specifier: string) => Promise<unknown>;
}

// The errors of the loaders name a file or a JSON path and never a value, so their text may be printed; a multi-issue
// message becomes one failed check per issue.
function issuesOf(error: unknown): string[] {
  if (!(error instanceof ConfigError)) return [`unexpected error (${error instanceof Error ? error.name : "non-Error value"})`];
  const lines = error.message.split("\n");
  return lines[0]?.endsWith(" is invalid:") ? lines.slice(1) : lines;
}

function servicesFor(config: LoadedConfig, entry: LoadedEntry, agentDir: string): HostServices {
  return {
    instance: config.instance,
    timeZone: config.timeZone ?? DEFAULT_TIME_ZONE,
    entryId: entryId(entry.entryId),
    agentDir,
    agentHome: agentHomeOf(agentDir),
    skillsDir: executorSkillsDirOf(agentDir),
    clock: systemClock,
    messenger() {
      throw new Error("no extension is built during an offline check");
    },
  };
}

// Offline validation of a deployment: the settings file, Pi's model registry, the models and each extension's own check.
// Nothing is started and nothing leaves the machine. Every line names a file or a settings path and holds no secret.
export async function checkConfig(options: CheckConfigOptions = {}): Promise<readonly CheckLine[]> {
  const lines: CheckLine[] = [];
  const pass = (text: string): void => void lines.push({ ok: true, text });
  const fail = (text: string): void => void lines.push({ ok: false, text });
  const failAll = (error: unknown): void => issuesOf(error).forEach(fail);
  const agentDir = options.agentDir ?? AGENT_DIR;
  const botDir = options.botDir ?? BOT_DIR;

  let config: LoadedConfig | undefined;
  try {
    config = await loadPivotConfig({ path: options.configPath ?? configPath(), ...(options.importPackage ? { importPackage: options.importPackage } : {}) });
    pass(`${config.path}: valid (${config.entries.length} extension entries)`);
  } catch (error) {
    failAll(error);
  }

  let models: Awaited<ReturnType<typeof openPiModels>> | undefined;
  try {
    models = await openPiModels(options.pi);
    pass("pi: model registry loaded (built-in providers, Pi's models.json and Pi's logins)");
  } catch (error) {
    failAll(error);
  }
  // Pivot's own credential file from before model logins moved to Pi: nothing reads it any more, and it still holds keys.
  const oldAuth = join(botDir, "auth.json");
  if (await access(oldAuth).then(() => true, () => false)) pass(`${oldAuth}: no longer read (model logins are Pi's); delete it`);

  if (config === undefined) return lines;

  try {
    const result = await loadPromptsFromConfig(config, { botDir, agentDir });
    if (result.files.length === 0) pass("prompts: no bot/AGENTS.md or agent/AGENTS.md found");
    // A file inside the home is named by its path within it (bot/AGENTS.md).
    const shown = (path: string): string => {
      const inside = relative(dirname(botDir), path);
      return inside.startsWith("..") ? path : inside;
    };
    for (const file of result.files) pass(`prompts: ${shown(file.path)} ${file.chars} chars`);
  } catch (error) {
    failAll(error);
  }

  if (models !== undefined) {
    try {
      const built = await buildModels(config, models);
      pass("models: main and executor resolve to a provider Pi knows, a defined model and a credential");
      // The level each role's requests run at. `models.executor.thinkingLevel` is the Executor's; the built-in Executor's
      // own `executors.builtin.thinking` narrows it for that Executor alone, so it is named when the file sets it.
      const builtinThinking = config.builtin?.thinking;
      pass(`thinking: main ${built.thinkingLevel}; executor ${built.executorThinkingLevel}${builtinThinking === undefined ? "" : ` (the built-in Executor: ${builtinThinking})`}`);
      // `executors.builtin.model` narrows the Executor's choice; a name that resolves to nothing is caught here, offline.
      const builtin = config.builtin?.model;
      if (builtin !== undefined && built.models.getModel(builtin.provider, builtin.model) === undefined) {
        fail(`executors.builtin.model: "${builtin.provider}/${builtin.model}" is not a model this Pivot knows`);
      } else if (builtin !== undefined) {
        pass(`executors.builtin.model: ${builtin.provider}/${builtin.model}`);
      }
    } catch (error) {
      failAll(error);
    }
  }

  // Counted from the entry's own declared `provides` only: the offline check never calls `create`, so an entry
  // that does not declare `provides: ["executor", ...]` is not counted here even when it would compose as one.
  const executorCount = config.entries.filter((entry) => entry.provides?.includes("executor")).length;
  pass(`executors: ${executorCount} executor ${executorCount === 1 ? "entry" : "entries"}; new Tickets run on ${config.defaultExecutor === undefined ? "the built-in Executor" : `extensions.${config.defaultExecutor}`}`);

  for (const entry of config.entries) {
    const where = `extensions.${entry.entryId}`;
    pass(`${where}.settings: valid for ${entry.packageName}`);
    if (!entry.definition.check) continue;
    try {
      for (const result of await entry.definition.check(entry.settings, servicesFor(config, entry, agentDir))) {
        (result.ok ? pass : fail)(`${where}.${result.message}`);
      }
    } catch (error) {
      fail(`${where}: the extension's check failed (${error instanceof PersonError ? error.message : error instanceof Error ? error.name : "error"})`);
    }
  }
  return lines;
}
