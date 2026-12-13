import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "@earendil-works/pi-schema";
import fc from "fast-check";
import { ConfigError } from "../src/config-error.ts";
import { configJsonSchema } from "../src/config-schema.ts";
import { loadPivotConfig, rootSchema } from "../src/config.ts";

const samplePath = join(dirname(fileURLToPath(import.meta.url)), "..", "config.example.json");
const sample = JSON.parse(await readFile(samplePath, "utf8")) as Record<string, any>;
const loaded = await loadPivotConfig({ path: samplePath });
const validate = compile(configJsonSchema(loaded.entries));

describe("the sample settings file", () => {
  it("passes the strict loader with the real extension packages", () => {
    assert.deepEqual(loaded.entries.map((e) => [e.entryId, e.packageName]), [
      ["discord", "@pivot/extension-messenger"],
      ["watchdog", "@pivot/extension-watchdog"],
      ["tool-bash", "@pivot/coding-tools"],
      ["tool-read", "@pivot/coding-tools"],
      ["tool-write", "@pivot/coding-tools"],
      ["tool-edit", "@pivot/coding-tools"],
      ["tool-codemode", "@pivot/coding-tools"],
      ["skills", "@pivot/agent-skills"],
      ["reply-policy", "@pivot/reply-policy"],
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
  it("describes every leaf delivered to the editor, including extension entry fields", () => {
    const check = (value: unknown, path: string): void => {
      assert.ok(value !== null && typeof value === "object", `${path} must be a schema`);
      const schema = value as { properties?: Record<string, unknown>; description?: unknown; additionalProperties?: unknown };
      if (schema.properties) {
        for (const [key, property] of Object.entries(schema.properties)) {
          if (key !== "$schema") check(property, `${path}.${key}`);
        }
      } else {
        assert.ok(typeof schema.description === "string", `${path} needs a description`);
        assert.ok(schema.description.trim().length > 0, `${path} needs a non-empty description`);
      }
      if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        check(schema.additionalProperties, `${path}.*`);
      }
    };
    check(configJsonSchema(loaded.entries), "config");
  });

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
    assert.equal(validate.check(mutate((c) => (c.runtime = { compaction: { backgroundPercent: 80 } }))), true, "a percent of the window, below 100");
    assert.equal(validate.check(mutate((c) => (c.runtime = { compaction: { backgroundPercent: 100 } }))), false, "100% is past the window");
    assert.equal(validate.check(mutate((c) => (c.runtime = { compaction: { backgroundPercent: 0 } }))), false, "0 is where the first token is, not an off switch");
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

  it("rejects console and operator: the console process and the operator socket are gone (structure 11)", () => {
    const mutate = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    assert.equal(validate.check(mutate((c) => (c.console = { port: 5050 }))), false);
    assert.equal(validate.check(mutate((c) => (c.operator = { enabled: false }))), false);
  });

  it("has no prompts or instructions key: a ticket names its repository as a workspace instead", () => {
    const mutate = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    assert.equal(validate.check(mutate((c) => (c.prompts = { projects: ["/a/repo"] }))), false);
    assert.equal(validate.check(mutate((c) => (c.instructions = { projects: [] }))), false);
  });

  it("accepts a timeZone string and rejects a non-string or an unknown key beside it", () => {
    const zone = (change: (copy: Record<string, any>) => void): unknown => {
      const copy = structuredClone(sample);
      change(copy);
      return copy;
    };
    assert.equal(validate.check(zone((c) => (c.timeZone = "Asia/Seoul"))), true);
    assert.equal(validate.check(sample), true, "omitting it stays valid: the default is UTC");
    assert.equal(validate.check(zone((c) => (c.timeZone = 9))), false);
    assert.equal(validate.check(zone((c) => (c.timeZone = ""))), false);
  });

  it("edd17cd1: editor and loader agree on generated main and home settings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pivot-schema-property-"));
    const path = join(dir, "config.json");
    try {
      const main = fc.record({
        codemode: fc.record({ enabled: fc.boolean(), inlineBudget: fc.nat({ max: 10000 }) }, { requiredKeys: [] }),
        loopRounds: fc.nat({ max: 10000 }),
      }, { requiredKeys: [] });
      const home = fc.record({ channel: fc.string({ minLength: 1 }) }, { requiredKeys: [] });
      const badMain = fc.oneof(
        fc.integer({ max: -1 }).map((inlineBudget) => ({ codemode: { inlineBudget } })),
        fc.string().map((enabled) => ({ codemode: { enabled } })),
      );
      const badHome = fc.oneof(fc.constant(""), fc.integer(), fc.boolean()).map((channel) => ({ channel }));
      await fc.assert(
        fc.asyncProperty(main, home, fc.option(badMain, { nil: undefined }), fc.option(badHome, { nil: undefined }), async (mainValue, homeValue, invalidMain, invalidHome) => {
          const candidate = { ...sample, main: invalidMain ?? mainValue, home: invalidHome ?? homeValue };
          await writeFile(path, JSON.stringify(candidate));
          const loaderAccepts = await loadPivotConfig({ path }).then(() => true, (error: unknown) => {
            assert.ok(error instanceof ConfigError);
            assert.equal(error.code, "invalid");
            return false;
          });
          assert.equal(loaderAccepts, invalidMain === undefined && invalidHome === undefined);
          assert.equal(validate.check(candidate), loaderAccepts);
        }),
        { seed: 170831, numRuns: 80 },
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("has the loader's root keys and required keys, so a file the loader accepts is not flagged by an editor", () => {
    const editor = configJsonSchema(loaded.entries) as { properties: Record<string, unknown>; required: string[] };
    const loader = rootSchema as { properties: Record<string, unknown>; required: string[] };
    assert.deepEqual(Object.keys(editor.properties).sort(), Object.keys(loader.properties).sort());
    assert.deepEqual([...editor.required].sort(), [...loader.required].sort());
  });

  it("accepts main.codemode and home.channel, which the loader accepts", async () => {
    const copy = structuredClone(sample);
    copy.main = { codemode: { enabled: true, inlineBudget: 0 } };
    copy.home = { channel: "discord" };
    const dir = await mkdtemp(join(tmpdir(), "pivot-config-schema-"));
    try {
      const path = join(dir, "config.json");
      await writeFile(path, JSON.stringify(copy));
      const config = await loadPivotConfig({ path });
      assert.deepEqual([config.main.codemode, config.home?.channel], [true, "discord"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    assert.equal(validate.check(copy), true);
    assert.equal(validate.check({ ...copy, main: { codemode: { enabled: "yes" } } }), false);
    assert.equal(validate.check({ ...copy, home: { channel: "" } }), false);
  });
});
