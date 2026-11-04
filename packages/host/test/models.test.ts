import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ConfigError, type LoadedConfig } from "../src/config.ts";
import { buildModels, DEFAULT_THINKING_LEVEL } from "../src/models.ts";

const KEY = "test-provider-key-xyz";
const reasoning = { reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high" } };

const providers: LoadedConfig["providers"] = {
  "prov-a": {
    baseUrl: "http://127.0.0.1:9/v1",
    api: "openai-completions",
    models: [{ id: "model-1", ...reasoning }, { id: "model-2", name: "Second", contextWindow: 1000, maxTokens: 100 }],
  },
  "prov-b": { baseUrl: "http://127.0.0.1:9/b", api: "openai-completions", compat: { supportsStore: false }, models: [{ id: "model-3" }] },
};

function config(patch: Partial<LoadedConfig> = {}): Pick<LoadedConfig, "path" | "providers" | "models"> {
  return {
    path: "/tmp/settings.json",
    providers,
    models: { main: { provider: "prov-a", model: "model-1" }, executor: { provider: "prov-b", model: "model-3" } },
    ...patch,
  };
}

async function store(entries: Record<string, unknown>): Promise<InMemoryCredentialStore> {
  const credentials = new InMemoryCredentialStore();
  for (const [id, credential] of Object.entries(entries)) await credentials.modify(id, async () => credential as never);
  return credentials;
}

async function rejection(promise: Promise<unknown>): Promise<ConfigError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ConfigError, `a ConfigError, got ${String(error)}`);
    assert.ok(!error.message.includes(KEY) && !String(error.stack).includes(KEY), "no key in the error");
    return error;
  }
  assert.fail("expected a rejection");
}

test("providers come from the settings; each key comes from the credential entry with the provider's id", async () => {
  const host = await buildModels(config(), await store({ "prov-a": { type: "api_key", key: KEY }, "prov-b": { type: "api_key", key: "other-key" } }));
  assert.deepEqual(host.mainModel, { provider: "prov-a", modelId: "model-1" });
  assert.deepEqual(host.executorModel, { provider: "prov-b", modelId: "model-3" });
  assert.equal(host.thinkingLevel, DEFAULT_THINKING_LEVEL);
  assert.equal(DEFAULT_THINKING_LEVEL, "medium");
  const main = host.models.getModel("prov-a", "model-1");
  assert.equal(main?.api, "openai-completions");
  assert.equal(main?.baseUrl, "http://127.0.0.1:9/v1");
  assert.equal(main?.reasoning, true);
  assert.equal((await host.models.getAuth(main!))?.auth.apiKey, KEY);
  const second = host.models.getModel("prov-a", "model-2");
  assert.deepEqual([second?.name, second?.contextWindow, second?.maxTokens], ["Second", 1000, 100]);
  const executor = host.models.getModel("prov-b", "model-3");
  assert.equal((await host.models.getAuth(executor!))?.auth.apiKey, "other-key", "a provider never gets another provider's key");
});

test("thinkingLevel from the settings is used", async () => {
  const base = config();
  const host = await buildModels(
    config({ models: { ...base.models, thinkingLevel: "high" } }),
    await store({ "prov-a": { type: "api_key", key: KEY }, "prov-b": { type: "api_key", key: KEY } }),
  );
  assert.equal(host.thinkingLevel, "high");
});

test("a chosen provider that is not defined fails at its settings path, naming no value", async () => {
  const base = config();
  const error = await rejection(
    buildModels(config({ models: { ...base.models, main: { provider: "undefined-provider-id", model: "model-1" } } }), await store({ "prov-b": { type: "api_key", key: KEY } })),
  );
  assert.equal(error.code, "invalid");
  assert.match(error.message, /^Settings file \/tmp\/settings\.json is invalid:\nmodels\.main\.provider: /);
  assert.ok(!error.message.includes("undefined-provider-id"));
});

test("a chosen model that the provider does not define fails at models.<role>.model", async () => {
  const base = config();
  const error = await rejection(
    buildModels(config({ models: { ...base.models, executor: { provider: "prov-b", model: "no-such-model-id" } } }), await store({ "prov-a": { type: "api_key", key: KEY }, "prov-b": { type: "api_key", key: KEY } })),
  );
  assert.match(error.message, /models\.executor\.model: /);
  assert.ok(!error.message.includes("no-such-model-id"));
});

test("a chosen provider without an api_key credential fails at models.<role>.provider, naming no value", async () => {
  for (const credentials of [await store({ "prov-b": { type: "api_key", key: KEY } }), await store({ "prov-a": { type: "api_key" }, "prov-b": { type: "api_key", key: KEY } }), await store({})]) {
    const error = await rejection(buildModels(config(), credentials));
    assert.equal(error.code, "invalid");
    assert.match(error.message, /models\.main\.provider: the chosen provider has no api_key credential/);
    assert.ok(!error.message.includes("prov-a"), "the provider id is not echoed");
  }
});

test("an entry for a provider that no role chooses is not needed", async () => {
  const base = config();
  const host = await buildModels(
    config({ models: { ...base.models, executor: { provider: "prov-a", model: "model-2" } } }),
    await store({ "prov-a": { type: "api_key", key: KEY } }),
  );
  assert.equal(host.executorModel.modelId, "model-2");
});
