import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "@earendil-works/pi-schema";
import { configJsonSchema } from "../src/config-schema.ts";
import { loadPivotConfig } from "../src/config.ts";

const samplePath = join(dirname(fileURLToPath(import.meta.url)), "..", "config.example.json");
const sample = JSON.parse(await readFile(samplePath, "utf8")) as Record<string, any>;
const loaded = await loadPivotConfig({ path: samplePath });
const validate = compile(configJsonSchema(loaded.entries));

describe("the sample settings file", () => {
  it("passes the strict loader with the real extension packages", () => {
    assert.deepEqual(loaded.entries.map((e) => [e.entryId, e.packageName, e.definition.kind]), [
      ["discord", "@pivot/extension-messenger", "messenger"],
      ["watchdog", "@pivot/extension-watchdog", "watchdog"],
    ]);
  });

  it("holds placeholders only: no 15-digit-or-longer number, and no secret-shaped key", () => {
    const text = JSON.stringify(sample);
    assert.doesNotMatch(text, /\d{15,}/);
    assert.doesNotMatch(text, /"(token|secret|password|apiKey)"/i);
  });

  it("chooses the models by Pi's provider and model ids, and the strict loader reads them", () => {
    assert.equal("providers" in sample, false, "providers come from Pi's models.json");
    assert.deepEqual(loaded.models.main, { provider: "<provider id>", model: "<model id>" });
    assert.equal(loaded.models.thinkingLevel, "medium");
  });
});

describe("the generated editor schema", () => {
  it("validates the sample settings file", () => {
    assert.equal(validate.check(sample), true);
  });

  it("rejects an unknown key, a wrong package, an invalid settings value and a missing root key", () => {
    const mutate = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    assert.equal(validate.check(mutate((c) => (c.extra = 1))), false);
    assert.equal(validate.check(mutate((c) => (c.extensions.discord.package = "@pivot/extension-other"))), false);
    assert.equal(validate.check(mutate((c) => (c.extensions.discord.settings.channelId = 5))), false);
    assert.equal(validate.check(mutate((c) => (c.extensions.discord.settings.unknown = "x"))), false);
    assert.equal(validate.check(mutate((c) => delete c.instance)), false);
    assert.equal(validate.check(mutate((c) => delete c.models)), false);
    assert.equal(validate.check(mutate((c) => (c.providers = {}))), false, "providers is no longer a settings key");
  });

  it("accepts the executors section and an executor entry's description and model, and rejects a malformed one", () => {
    const mutate = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    assert.equal(validate.check(mutate((c) => (c.executors = { default: "coder" }))), true);
    assert.equal(validate.check(mutate((c) => (c.extensions.discord.description = "Says what it is for."))), true);
    assert.equal(validate.check(mutate((c) => (c.extensions.discord.model = { provider: "p", model: "m" }))), true);
    // `default` is optional so a file can set only `maxTurns`; an empty block just means the built-in Executor.
    assert.equal(validate.check(mutate((c) => (c.executors = {}))), true);
    assert.equal(validate.check(mutate((c) => (c.executors = { maxTurns: 200 }))), true);
    assert.equal(validate.check(mutate((c) => (c.executors = { maxTurns: 0 }))), false);
    assert.equal(validate.check(mutate((c) => (c.runtime = { restartLimit: 3, compaction: { backgroundTokens: 0 } }))), true);
    assert.equal(validate.check(mutate((c) => (c.runtime = { restartLimit: 0 }))), false);
    assert.equal(validate.check(mutate((c) => (c.runtime = { stopWaitMs: 1 }))), false);
    assert.equal(validate.check(mutate((c) => (c.executors = { default: "" }))), false);
    assert.equal(validate.check(mutate((c) => (c.executors = { default: "a", other: 1 }))), false);
    assert.equal(validate.check(mutate((c) => (c.extensions.discord.description = ""))), false);
  });

  it("accepts an entry for an extension that is not installed yet, so setup can add one", () => {
    const copy = structuredClone(sample);
    copy.extensions.another = { package: "@pivot/extension-new", settings: { anything: true } };
    assert.equal(validate.check(copy), true);
  });

  it("accepts the console block and rejects a malformed one", () => {
    const mutate = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    assert.equal(validate.check(mutate((c) => (c.console = { port: 5050, tailscale: { enabled: true, allow: ["alice@github"] } }))), true);
    assert.equal(validate.check(mutate((c) => (c.console = {}))), true);
    assert.equal(validate.check(mutate((c) => (c.console = { port: 0 }))), false);
    assert.equal(validate.check(mutate((c) => (c.console = { tailscale: { allow: [] } }))), false);
    assert.equal(validate.check(mutate((c) => (c.console = { unknown: 1 }))), false);
  });

  it("accepts prompts.projects and the deprecated instructions.projects as a list of strings and rejects a malformed one", () => {
    const mutate = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    for (const key of ["prompts", "instructions"]) {
      assert.equal(validate.check(mutate((c) => (c[key] = { projects: ["/a/repo"] }))), true);
      assert.equal(validate.check(mutate((c) => (c[key] = {}))), true);
      assert.equal(validate.check(mutate((c) => (c[key] = { projects: [1] }))), false);
      assert.equal(validate.check(mutate((c) => (c[key] = { projects: [], extra: 1 }))), false);
    }
  });
});
