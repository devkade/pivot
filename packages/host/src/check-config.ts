import { dirname, relative } from "node:path";
import { OperatorError, systemClock, type HostServices } from "@pivot/plugin-sdk";
import { AuthError, loadAuth } from "./auth.ts";
import { ConfigError, configPath, loadPivotConfig, type LoadedConfig, type LoadedEntry } from "./config.ts";
import { loadInstructionsFromConfig } from "./instructions.ts";
import { buildModels } from "./models.ts";
import { AGENT_DIR, AUTH_PATH, BOT_DIR } from "./paths.ts";

export interface CheckLine {
  readonly ok: boolean;
  readonly text: string;
}

export interface CheckConfigOptions {
  readonly configPath?: string;
  readonly authPath?: string;
  readonly agentDir?: string;
  readonly botDir?: string;
  readonly importPackage?: (specifier: string) => Promise<unknown>;
}

// The errors of the loaders name a file or a JSON path and never a value, so their text may be printed; a multi-issue
// message becomes one failed check per issue.
function issuesOf(error: unknown): string[] {
  if (!(error instanceof ConfigError || error instanceof AuthError)) return [`unexpected error (${error instanceof Error ? error.name : "non-Error value"})`];
  const lines = error.message.split("\n");
  return lines[0]?.endsWith(" is invalid:") ? lines.slice(1) : lines;
}

function servicesFor(config: LoadedConfig, entry: LoadedEntry, agentDir: string): HostServices {
  return {
    instance: config.instance,
    entryId: entry.entryId,
    agentDir,
    clock: systemClock,
    messenger() {
      throw new Error("no plugin is built during an offline check");
    },
  };
}

// Offline validation of a deployment: the settings file, the credential file, the models and each plugin's own check.
// Nothing is started and nothing leaves the machine. Every line names a file or a settings path and holds no secret.
export async function checkConfig(options: CheckConfigOptions = {}): Promise<readonly CheckLine[]> {
  const lines: CheckLine[] = [];
  const pass = (text: string): void => void lines.push({ ok: true, text });
  const fail = (text: string): void => void lines.push({ ok: false, text });
  const failAll = (error: unknown): void => issuesOf(error).forEach(fail);
  const agentDir = options.agentDir ?? AGENT_DIR;
  const authPath = options.authPath ?? AUTH_PATH;
  const botDir = options.botDir ?? BOT_DIR;

  let config: LoadedConfig | undefined;
  try {
    config = await loadPivotConfig({ path: options.configPath ?? configPath(), ...(options.importPackage ? { importPackage: options.importPackage } : {}) });
    pass(`${config.path}: valid (${config.entries.length} plugin entries)`);
  } catch (error) {
    failAll(error);
  }

  let auth: Awaited<ReturnType<typeof loadAuth>> | undefined;
  try {
    auth = await loadAuth(authPath);
    pass(`${authPath}: mode 0600 and readable`);
  } catch (error) {
    failAll(error);
  }

  if (config === undefined) return lines;

  try {
    const result = await loadInstructionsFromConfig(config, { botDir, agentDir });
    if (result.files.length === 0) pass("instructions: no bot/AGENTS.md, agent/AGENTS.md or project AGENTS.md found");
    // A file inside the home is named by its path within it (bot/AGENTS.md), a project's by its absolute path.
    const shown = (path: string): string => {
      const inside = relative(dirname(botDir), path);
      return inside.startsWith("..") ? path : inside;
    };
    for (const file of result.files) pass(`instructions: ${shown(file.path)} ${file.chars} chars`);
  } catch (error) {
    failAll(error);
  }

  if (auth !== undefined) {
    try {
      const built = await buildModels(config, auth);
      pass("models: main and executor resolve to a defined provider, a defined model and a stored credential");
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

  const executorCount = config.entries.filter((entry) => entry.definition.kind === "executor").length;
  pass(`executors: ${executorCount} executor ${executorCount === 1 ? "entry" : "entries"}; new Tickets run on ${config.defaultExecutor === undefined ? "the built-in Executor" : `plugins.${config.defaultExecutor}`}`);

  for (const entry of config.entries) {
    const where = `plugins.${entry.entryId}`;
    pass(`${where}.settings: valid for ${entry.packageName}`);
    if (!entry.definition.check) continue;
    try {
      for (const result of await entry.definition.check(entry.settings, servicesFor(config, entry, agentDir))) {
        (result.ok ? pass : fail)(`${where}.${result.message}`);
      }
    } catch (error) {
      fail(`${where}: the plugin's check failed (${error instanceof OperatorError ? error.message : error instanceof Error ? error.name : "error"})`);
    }
  }
  return lines;
}
