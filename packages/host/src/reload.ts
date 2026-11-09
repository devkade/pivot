import type { Models } from "@earendil-works/pi-ai";
import type { LiveSettings } from "@pivot/core";
import { ConfigError, loadLiveConfig, type ModelChoice } from "./config.ts";
import { DEFAULT_THINKING_LEVEL } from "./models.ts";

export interface ReloadInput {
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
    return `${label}: "${choice.provider}/${choice.model}" is not a model the running Pivot knows (providers change only on restart)`;
  }
  const auth = await models.getAuth(choice.provider).catch(() => undefined);
  return auth === undefined ? `${label}: the provider "${choice.provider}" has no credential in auth.json` : undefined;
}

// Re-reads the settings file and applies the live part (ADR 0009 stands: nothing else is re-read). A bad file or an unknown
// model changes nothing and returns false, so a half-written edit cannot take a running Pivot down.
export async function reloadLive(input: ReloadInput): Promise<boolean> {
  try {
    const next = await loadLiveConfig(input.path, input.startedRoot);
    const problems = (
      await Promise.all([checkChoice(input.models, "models.main", next.models.main), checkChoice(input.models, "models.executor", next.models.executor)])
    ).filter((problem): problem is string => problem !== undefined);
    if (problems.length > 0) throw new ConfigError("invalid", problems.join("; "));
    const live: LiveSettings = {
      mainModel: { provider: next.models.main.provider, modelId: next.models.main.model },
      executorModel: { provider: next.models.executor.provider, modelId: next.models.executor.model },
      thinkingLevel: next.models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
      ...(next.maxTurns === undefined ? {} : { maxTurns: next.maxTurns }),
    };
    await input.apply(live);
    input.log(
      `pivot: reload applied main=${live.mainModel!.provider}/${live.mainModel!.modelId} executor=${live.executorModel!.provider}/${live.executorModel!.modelId} thinking=${live.thinkingLevel}${live.maxTurns === undefined ? "" : ` maxTurns=${live.maxTurns}`}`,
    );
    if (next.restartKeys.length > 0) input.log(`pivot: reload: changed but only a restart applies them: ${next.restartKeys.join(", ")}`);
    return true;
  } catch (error) {
    input.log(`pivot: reload rejected, nothing changed: ${error instanceof Error ? error.message : "unknown error"}`);
    return false;
  }
}
