import type { CredentialStore, Model, ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { ModelRef } from "@earendil-works/pi-durable";
import { ConfigError, type LoadedConfig } from "./config.ts";

export const DEFAULT_THINKING_LEVEL: ModelThinkingLevel = "medium";

export interface HostModels {
  readonly models: Models;
  readonly mainModel: ModelRef;
  readonly executorModel: ModelRef;
  readonly thinkingLevel: ModelThinkingLevel;
}

const ROLES = ["main", "executor"] as const;

// Builds the model providers from the settings file's `providers` section. A provider's key is never in the settings file:
// pi-ai reads the credential stored under the provider's id in the credential store (auth.json) and hands it to resolve().
// Errors name the settings path (models.main.provider) and never a value from the file.
export async function buildModels(
  config: Pick<LoadedConfig, "path" | "providers" | "models"> & { readonly entries?: LoadedConfig["entries"] },
  credentials: CredentialStore,
): Promise<HostModels> {
  const models = createModels({ credentials });
  for (const [providerId, provider] of Object.entries(config.providers)) {
    models.setProvider(
      createProvider<"openai-completions">({
        id: providerId,
        baseUrl: provider.baseUrl,
        auth: {
          apiKey: {
            name: "api key from the credential file",
            resolve: async ({ credential }) => (credential?.key ? { auth: { apiKey: credential.key }, source: "auth.json" } : undefined),
          },
        },
        api: openAICompletionsApi(),
        models: provider.models.map((m) => ({
          id: m.id,
          name: m.name ?? m.id,
          api: "openai-completions" as const,
          provider: providerId,
          baseUrl: provider.baseUrl,
          input: m.input ?? ["text"],
          reasoning: m.reasoning ?? false,
          ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: m.contextWindow ?? 200_000,
          maxTokens: m.maxTokens ?? 32_000,
          ...(provider.compat ? { compat: provider.compat as Model<"openai-completions">["compat"] } : {}),
        })),
      }),
    );
  }

  const problems: string[] = [];
  const choices = [
    ...ROLES.map((role) => [`models.${role}`, config.models[role]] as const),
    ...(config.entries ?? []).flatMap((entry) => (entry.model === undefined ? [] : [[`plugins.${entry.entryId}.model`, entry.model] as const])),
  ];
  for (const [label, choice] of choices) {
    if (!(choice.provider in config.providers)) {
      problems.push(`${label}.provider: no provider with this id is defined in "providers"`);
      continue;
    }
    if (models.getModel(choice.provider, choice.model) === undefined) {
      problems.push(`${label}.model: the chosen model is not defined for the provider`);
    }
    const auth = await models.getAuth(choice.provider).catch(() => undefined);
    if (auth === undefined) {
      problems.push(`${label}.provider: the chosen provider has no api_key credential in auth.json under its id; add one`);
    }
  }
  if (problems.length > 0) throw new ConfigError("invalid", `Settings file ${config.path} is invalid:\n${problems.join("\n")}`);

  return {
    models,
    mainModel: { provider: config.models.main.provider, modelId: config.models.main.model },
    executorModel: { provider: config.models.executor.provider, modelId: config.models.executor.model },
    thinkingLevel: config.models.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
  };
}
