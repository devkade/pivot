import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { loadOpencodexModels, PREFERRED_MODEL } from "../src/models.ts";

const KEY = "opencodex-test-key-xyz";
const dir = await mkdtemp(join(tmpdir(), "pivot-models-"));
after(() => rm(dir, { recursive: true, force: true }));

async function config(providers: unknown): Promise<string> {
  const path = join(dir, `models-${Math.random().toString(36).slice(2)}.json`);
  await writeFile(path, JSON.stringify({ providers }));
  return path;
}

const reasoning = { reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high" } };

test("the opencodex provider is built and Sonnet is picked with thinking medium", async () => {
  const path = await config({
    opencodex: {
      baseUrl: "http://127.0.0.1:9/v1",
      api: "openai-completions",
      apiKey: KEY,
      models: [{ id: "anthropic2/claude-haiku-4-5", ...reasoning }, { id: PREFERRED_MODEL, ...reasoning }],
    },
  });
  const host = await loadOpencodexModels(path, {});
  assert.deepEqual(host.mainModel, { provider: "opencodex", modelId: PREFERRED_MODEL });
  assert.deepEqual(host.executorModel, host.mainModel);
  assert.equal(host.thinkingLevel, "medium");
  const model = host.models.getModel("opencodex", PREFERRED_MODEL);
  assert.equal(model?.api, "openai-completions");
  assert.equal(model?.baseUrl, "http://127.0.0.1:9/v1");
  assert.equal((await host.models.getAuth(model!))?.auth.apiKey, KEY);
});

test("an apiKey naming an environment variable resolves through it", async () => {
  const path = await config({
    opencodex: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "OPENCODEX_KEY", models: [{ id: "x/claude-sonnet-5" }] },
  });
  const host = await loadOpencodexModels(path, { OPENCODEX_KEY: KEY });
  assert.equal(host.mainModel.modelId, "x/claude-sonnet-5");
  assert.equal((await host.models.getAuth(host.models.getModel("opencodex", "x/claude-sonnet-5")!))?.auth.apiKey, KEY);
});

test("a missing provider or Sonnet model is refused without the key in the message", async () => {
  await assert.rejects(loadOpencodexModels(await config({}), {}), /lacks providers\.opencodex/);
  const noSonnet = await config({
    opencodex: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: KEY, models: [{ id: "x/haiku" }] },
  });
  await assert.rejects(loadOpencodexModels(noSonnet, {}), (error: Error) => /no Sonnet/.test(error.message) && !error.message.includes(KEY));
});
