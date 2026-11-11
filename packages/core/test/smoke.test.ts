import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { EXTENSION_SDK_PACKAGE_NAME } from "@pivot/extension-api";

test("pi-durable harness opens on memory storage and yields a root", async () => {
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage([fauxText("ok")])]);
  const model = { provider: "faux", modelId: "faux-1" };

  const harness = await Harness.open(new MemoryStorage(), { models, registry: createRegistry() }, BACKGROUND_CONTEXT);
  const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model } });
  assert.ok(root);
  await harness.close(BACKGROUND_CONTEXT);
});

test("workspace extension-api resolves as a .ts import under node", () => {
  assert.equal(EXTENSION_SDK_PACKAGE_NAME, "@pivot/extension-api");
});
