import type { Models } from "@earendil-works/pi-ai";
import type { InputMode, LiveSettings } from "@pivot/core";
import { loadLiveConfig, type ModelChoice, type ModelsConfig, type PromptSource } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import { DEFAULT_THINKING_LEVEL } from "./models.ts";

interface ReloadInput {
  readonly path: string;
  // The parsed settings file the running host started from; a reload names the keys that differ from it and need a restart.
  readonly startedRoot: Readonly<Record<string, unknown>>;
  // The running host's model registry. A reload never rebuilds it: a model it does not know needs a restart.
  readonly models: Models;
  readonly apply: (live: LiveSettings) => Promise<void>;
  readonly log: (line: string) => void;
}

async function checkChoice(models: Models, label: string, choice: ModelChoice): Promise<string | undefined> {
  if (models.getModel(choice.provider, choice.model) === undefined) {
    return `${label}: "${choice.provider}/${choice.model}" is not a model the running Pivot knows (Pi's models.json is read only at start)`;
  }
  const auth = await models.getAuth(choice.provider).catch(() => undefined);
  return auth === undefined ? `${label}: the provider "${choice.provider}" has no credential in Pi` : undefined;
}

// What a reload of the settings file changed: the keys only a new process applies, and the prompt layers' inputs as
// they are now (the models the environment layer names, the project directories to follow).
export interface LiveReload {
  readonly live: LiveSettings;
  readonly restartKeys: readonly string[];
  readonly promptSource: PromptSource;
}

// The live part of a settings file as the core takes it. The one mapping, so what a reload applies and what the
// process started with are the same values.
export function liveOf(models: ModelsConfig, maxTurns: number | undefined, inputMode: InputMode): LiveSettings {
  return {
    mainModel: { provider: models.main.provider, modelId: models.main.model },
    executorModel: { provider: models.executor.provider, modelId: models.executor.model },
    thinkingLevel: models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
    executorThinkingLevel: models.executor.thinkingLevel ?? models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
    maxTurns: maxTurns ?? null,
    inputMode,
  };
}

// The one wording for what a reload applied: the models, the thinking levels and the turn limit, never a credential. The
// Executor's own level is named only when it is not the shared one, so a reload of a file that names none reads as before.
export function liveLine(live: LiveSettings): string {
  const executorLevel = live.executorThinkingLevel === undefined || live.executorThinkingLevel === live.thinkingLevel ? "" : ` executorThinking=${live.executorThinkingLevel}`;
  return `pivot: reload applied main=${live.mainModel!.provider}/${live.mainModel!.modelId} executor=${live.executorModel!.provider}/${live.executorModel!.modelId} thinking=${live.thinkingLevel}${executorLevel}${live.maxTurns === undefined ? "" : ` maxTurns=${live.maxTurns ?? "default"}`}`;
}

// Re-reads the settings file and applies the live part (nothing else is re-read). Throws when the file is invalid or
// names a model the running Pivot does not know, having changed nothing: the caller decides what to say about it.
export async function applyLive(input: ReloadInput): Promise<LiveReload> {
  const next = await loadLiveConfig(input.path, input.startedRoot);
  const problems = (
    await Promise.all([checkChoice(input.models, "models.main", next.models.main), checkChoice(input.models, "models.executor", next.models.executor)])
  ).filter((problem): problem is string => problem !== undefined);
  if (problems.length > 0) throw new ConfigError("invalid", problems.join("; "));
  const live = liveOf(next.models, next.maxTurns, next.input.mode);
  await input.apply(live);
  return { live, restartKeys: next.restartKeys, promptSource: next.promptSource };
}

// SIGHUP's path: the same apply, with the failure and the restart keys turned into one log line each. A bad file or an
// unknown model changes nothing and returns false, so a half-written edit cannot take a running Pivot down.
export async function reloadLive(input: ReloadInput): Promise<boolean> {
  try {
    const { live, restartKeys } = await applyLive(input);
    input.log(liveLine(live));
    if (restartKeys.length > 0) input.log(`pivot: reload: changed but only a restart applies them: ${restartKeys.join(", ")}`);
    return true;
  } catch (error) {
    input.log(`pivot: reload rejected, nothing changed: ${error instanceof Error ? error.message : "unknown error"}`);
    return false;
  }
}

