import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { LoadedConfig } from "../src/config.ts";
import { ConfigError } from "../src/config-error.ts";
import { buildModels, DEFAULT_THINKING_LEVEL, openPiModels } from "../src/models.ts";

// Pi's registry over a temporary auth.json and models.json: the real ModelRuntime, never the user's ~/.pi/agent.
const KEY = "test-provider-key-xyz";
const MODELS_KEY = "models-json-key-xyz";
const dir = await mkdtemp(join(tmpdir(), "pivot-models-"));
after(() => rm(dir, { recursive: true, force: true }));

const reasoning = { reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high" } };
const piModelsJson = {
  providers: {
    "prov-a": {
      baseUrl: "http://127.0.0.1:9/v1",
      api: "openai-completions",
      models: [{ id: "model-1", ...reasoning }, { id: "model-2", name: "Second", contextWindow: 1000, maxTokens: 100 }],
    },
    "prov-b": { baseUrl: "http://127.0.0.1:9/b", api: "openai-completions", apiKey: MODELS_KEY, models: [{ id: "model-3" }] },
  },
};

let counter = 0;
async function pi(auth: Record<string, unknown>, models: unknown = piModelsJson) {
  const base = join(dir, `pi${counter++}`);
  const authPath = `${base}-auth.json`;
  const modelsPath = `${base}-models.json`;
  await writeFile(authPath, JSON.stringify(auth), { mode: 0o600 });
  await writeFile(modelsPath, typeof models === "string" ? models : JSON.stringify(models));
  return { authPath, modelsPath, models: await openPiModels({ authPath, modelsPath }) };
}

function config(patch: Partial<LoadedConfig> = {}): Pick<LoadedConfig, "path" | "models"> {
  return {
    path: "/tmp/settings.json",
    models: { main: { provider: "prov-a", model: "model-1" }, executor: { provider: "prov-b", model: "model-3" } },
    ...patch,
  };
}

async function rejection(promise: Promise<unknown>): Promise<ConfigError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ConfigError, `a ConfigError, got ${String(error)}`);
    for (const secret of [KEY, MODELS_KEY]) assert.ok(!error.message.includes(secret) && !String(error.stack).includes(secret), "no key in the error");
    return error;
  }
  assert.fail("expected a rejection");
}

test("providers come from Pi's models.json; a key comes from Pi's auth.json under the provider's id or from models.json", async () => {
  const host = await buildModels(config(), (await pi({ "prov-a": { type: "api_key", key: KEY } })).models);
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
  assert.equal((await host.models.getAuth(executor!))?.auth.apiKey, MODELS_KEY, "a provider never gets another provider's key");
});

test("a pi-ai built-in provider is selectable with a login in Pi's auth.json", async () => {
  const { models } = await pi({ "prov-a": { type: "api_key", key: KEY } });
  const builtin = models.getProviders().find((provider) => provider.getModels().length > 0 && !(provider.id in piModelsJson.providers));
  assert.ok(builtin, "pi-ai ships built-in providers");
  const model = builtin.getModels()[0]!.id;
  const { models: loggedIn } = await pi({ [builtin.id]: { type: "api_key", key: KEY } });
  const host = await buildModels(config({ models: { main: { provider: builtin.id, model }, executor: { provider: builtin.id, model } } }), loggedIn);
  assert.equal(host.mainModel.provider, builtin.id);
});

test("Anthropic's built-in Opus 5.6 is selectable from the authenticated chat catalogue", async (t) => {
  const { models } = await pi({ anthropic: { type: "api_key", key: KEY } }, { providers: {} });
  t.after(() => models.dispose());
  const choice = { provider: "anthropic", model: "claude-opus-5-6" };
  const host = await buildModels(config({ models: { main: choice, executor: choice } }), models);
  const opus = (await host.models.getAvailable()).find(({ provider, id }) => provider === choice.provider && id === choice.model);
  assert.ok(opus);
  assert.equal(opus.api, "anthropic-messages");
  assert.equal(opus.baseUrl, "https://api.anthropic.com");
  assert.deepEqual(host.mainModel, { provider: opus.provider, modelId: opus.id });
  assert.deepEqual(host.executorModel, host.mainModel);
});

test("a login Pi stores after Pivot opened its registry reaches the running registry", async () => {
  const { authPath, models } = await pi({});
  assert.equal(await models.getAuth("prov-a"), undefined);
  await writeFile(authPath, JSON.stringify({ "prov-a": { type: "api_key", key: KEY } }));
  assert.equal((await models.getAuth("prov-a"))?.auth.apiKey, KEY);
});

test("thinkingLevel from the settings is used", async () => {
  const base = config();
  const host = await buildModels(config({ models: { ...base.models, thinkingLevel: "high" } }), (await pi({ "prov-a": { type: "api_key", key: KEY } })).models);
  assert.equal(host.thinkingLevel, "high");
  assert.equal(host.executorThinkingLevel, "high", "the Executor follows the shared level when it names none");
});

test("the Executor's own thinkingLevel is used for its Tickets and leaves Main's alone", async () => {
  const base = config();
  const host = await buildModels(
    config({ models: { ...base.models, executor: { ...base.models.executor, thinkingLevel: "xhigh" }, thinkingLevel: "low" } }),
    (await pi({ "prov-a": { type: "api_key", key: KEY } })).models,
  );
  assert.equal(host.executorThinkingLevel, "xhigh");
  assert.equal(host.thinkingLevel, "low");
});

test("a chosen provider Pi does not know fails at its settings path, naming no value", async () => {
  const base = config();
  const error = await rejection(
    buildModels(config({ models: { ...base.models, main: { provider: "undefined-provider-id", model: "model-1" } } }), (await pi({ "prov-a": { type: "api_key", key: KEY } })).models),
  );
  assert.equal(error.code, "invalid");
  assert.match(error.message, /^Settings file \/tmp\/settings\.json is invalid:\nmodels\.main\.provider: Pi knows no provider/);
  assert.ok(!error.message.includes("undefined-provider-id"));
});

test("a chosen model that the provider does not define fails at models.<role>.model", async () => {
  const base = config();
  const error = await rejection(
    buildModels(config({ models: { ...base.models, executor: { provider: "prov-b", model: "no-such-model-id" } } }), (await pi({ "prov-a": { type: "api_key", key: KEY } })).models),
  );
  assert.match(error.message, /models\.executor\.model: /);
  assert.ok(!error.message.includes("no-such-model-id"));
});

test("a chosen provider without a credential in Pi fails at models.<role>.provider, naming no value", async () => {
  for (const auth of [{}, { "prov-a": { type: "api_key" } }, { "prov-b": { type: "api_key", key: KEY } }]) {
    const error = await rejection(buildModels(config(), (await pi(auth)).models));
    assert.equal(error.code, "invalid");
    assert.match(error.message, /models\.main\.provider: the chosen provider has no credential in Pi/);
    assert.ok(!error.message.includes("prov-a"), "the provider id is not echoed");
  }
});

test("a models.json Pi cannot load stops the open without quoting the file", async () => {
  const error = await rejection(pi({}, `{ "providers": { "x": { "apiKey": "${MODELS_KEY}" `));
  assert.equal(error.code, "invalid");
  assert.match(error.message, /^Pi's models\.json \(.*\) could not be loaded; run pi to see why$/);
});
