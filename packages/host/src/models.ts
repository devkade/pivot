import type { ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { LoadedConfig } from "./config.ts";
import { ConfigError } from "./config-error.ts";
import { withRequestTelemetry } from "./model-telemetry.ts";

export const DEFAULT_THINKING_LEVEL: ModelThinkingLevel = "medium";

export interface HostModels {
  readonly models: Models;
  readonly mainModel: ModelRef;
  readonly executorModel: ModelRef;
  // Main's thinking level (`models.thinkingLevel`, else the default).
  readonly thinkingLevel: ModelThinkingLevel;
  // The level every Executor's Tickets run at (`models.executor.thinkingLevel`), else the shared one. It reaches the core
  // as its own value, so a Ticket's per-Executor and per-Ticket levels sit above it without changing Main's.
  readonly executorThinkingLevel: ModelThinkingLevel;
}

// Where Pi keeps its logins and its own providers. Unset, Pi's defaults: `~/.pi/agent/auth.json` and `models.json`
// (`PI_CODING_AGENT_DIR` moves both). Tests point them at a temporary directory.
export interface PiModelPaths {
  readonly authPath?: string;
  readonly modelsPath?: string;
}

// Pi's model registry: pi-ai's built-in providers, the providers of Pi's models.json and Pi's logins, shared with
// pi itself, so a login or a token refresh in either reaches both. Opened offline: no catalog is fetched over the network.
// A models.json Pi cannot read stops startup; its error text is not shown, because the file can hold a literal key.
export async function openPiModels(paths: PiModelPaths = {}): Promise<ModelRuntime> {
  const runtime = await ModelRuntime.create({
    ...(paths.authPath === undefined ? {} : { authPath: paths.authPath }),
    ...(paths.modelsPath === undefined ? {} : { modelsPath: paths.modelsPath }),
  });
  if (runtime.getError() !== undefined) {
    throw new ConfigError("invalid", `Pi's models.json${paths.modelsPath === undefined ? "" : ` (${paths.modelsPath})`} could not be loaded; run pi to see why`);
  }
  return runtime;
}

const ROLES = ["main", "executor"] as const;

// Checks the settings file's model choices against Pi's registry: each names a provider Pi knows, a model of that provider
// and a provider with a credential (a login, or a key in Pi's models.json). Errors name the settings path
// (models.main.provider) and never a value from either file.
export async function buildModels(config: Pick<LoadedConfig, "path" | "models"> & { readonly entries?: LoadedConfig["entries"] }, models: Models): Promise<HostModels> {
  const problems: string[] = [];
  const choices = [
    ...ROLES.map((role) => [`models.${role}`, config.models[role]] as const),
    ...(config.entries ?? []).flatMap((entry) => (entry.model === undefined ? [] : [[`extensions.${entry.entryId}.model`, entry.model] as const])),
  ];
  for (const [label, choice] of choices) {
    if (models.getProvider(choice.provider) === undefined) {
      problems.push(`${label}.provider: Pi knows no provider with this id (pi-ai's built-in providers and Pi's models.json)`);
      continue;
    }
    if (models.getModel(choice.provider, choice.model) === undefined) {
      problems.push(`${label}.model: the chosen model is not defined for the provider`);
    }
    const auth = await models.getAuth(choice.provider).catch(() => undefined);
    if (auth === undefined) {
      problems.push(`${label}.provider: the chosen provider has no credential in Pi; log in with pi (/login) or give it an apiKey in Pi's models.json`);
    }
  }
  if (problems.length > 0) throw new ConfigError("invalid", `Settings file ${config.path} is invalid:\n${problems.join("\n")}`);

  return {
    // Wrapped once here, where every host path takes its models: Durable calls `streamSimple`/`completeSimple` and the
    // deferred poll on this object, and pi-coding-agent's `ModelRuntime` opens no `pi.ai.request` span itself.
    models: models instanceof ModelRuntime ? withRequestTelemetry(models) : models,
    mainModel: { provider: config.models.main.provider, modelId: config.models.main.model },
    executorModel: { provider: config.models.executor.provider, modelId: config.models.executor.model },
    thinkingLevel: config.models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
    executorThinkingLevel: config.models.executor.thinkingLevel ?? config.models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
  };
}
