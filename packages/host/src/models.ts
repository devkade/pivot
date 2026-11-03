import { readFile } from "node:fs/promises";
import type { Model, ModelThinkingLevel, Models } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { ModelRef } from "@earendil-works/pi-durable";
import { PI_MODELS_PATH } from "./paths.ts";

export const OPENCODEX = "opencodex";
export const PREFERRED_MODEL = "anthropic2/claude-sonnet-5-5";

export interface HostModels {
  readonly models: Models;
  readonly mainModel: ModelRef;
  readonly executorModel: ModelRef;
  readonly thinkingLevel: ModelThinkingLevel;
}

interface OpencodexEntry {
  id: string;
  name?: string;
  input?: Model<"openai-completions">["input"];
  reasoning?: boolean;
  thinkingLevelMap?: Model<"openai-completions">["thinkingLevelMap"];
  contextWindow?: number;
  maxTokens?: number;
}

// models.json may hold the key itself or the name of an environment variable holding it (Pi convention).
function resolveKey(apiKey: string, env: NodeJS.ProcessEnv): string {
  return env[apiKey] ?? apiKey;
}

// Development models: the opencodex proxy provider from ~/.pi/agent/models.json, Sonnet with thinking medium.
export async function loadOpencodexModels(path: string = PI_MODELS_PATH, env: NodeJS.ProcessEnv = process.env): Promise<HostModels> {
  let config: { providers?: Record<string, { baseUrl?: unknown; api?: unknown; apiKey?: unknown; compat?: unknown; models?: unknown }> };
  try {
    config = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error(`Cannot read the model configuration ${path}`);
  }
  const provider = config.providers?.[OPENCODEX];
  if (!provider || typeof provider.baseUrl !== "string" || typeof provider.apiKey !== "string" || !Array.isArray(provider.models)) {
    throw new Error(`${path} lacks providers.${OPENCODEX} with baseUrl, apiKey and models`);
  }
  if (provider.api !== "openai-completions") {
    throw new Error(`providers.${OPENCODEX}.api is "${String(provider.api)}"; the host supports only openai-completions`);
  }
  const baseUrl = provider.baseUrl;
  const key = resolveKey(provider.apiKey, env);
  const entries = provider.models as OpencodexEntry[];
  const chosen = entries.find((m) => m.id === PREFERRED_MODEL) ?? entries.find((m) => /sonnet/i.test(m.id));
  if (!chosen) throw new Error(`providers.${OPENCODEX} has no Sonnet model`);

  const models = createModels();
  models.setProvider(
    createProvider<"openai-completions">({
      id: OPENCODEX,
      baseUrl,
      auth: { apiKey: { name: "opencodex proxy key", resolve: async () => ({ auth: { apiKey: key }, source: "models.json" }) } },
      api: openAICompletionsApi(),
      models: entries.map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        api: "openai-completions" as const,
        provider: OPENCODEX,
        baseUrl,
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
  const ref: ModelRef = { provider: OPENCODEX, modelId: chosen.id };
  return { models, mainModel: ref, executorModel: ref, thinkingLevel: "medium" };
}
