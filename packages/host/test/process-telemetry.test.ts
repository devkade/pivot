import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { canonicalJson, CONFIG_CHANGE_SPAN, createChangeRecorder, fingerprint, PROCESS_OPEN_SPAN, recordConfigChange, recordProcessOpen } from "../src/process-telemetry.ts";

const on = { config: '{"instance":"secret-ish"}', settings: '{"main":"m"}', mainPrompt: "be Main", executorPrompt: "be an Executor" };

test("a process open records why it started and fingerprints of what it runs on, never the text", async () => {
  const telemetry = new InMemoryTelemetryContext();
  await recordProcessOpen(telemetry, { generation: 3, cause: "swap", reason: "the core changed" }, on);
  await recordProcessOpen(telemetry, undefined, { ...on, mainPrompt: "be Main, edited" });
  const opens = telemetry.getSpans().filter((span) => span.name === PROCESS_OPEN_SPAN);
  assert.deepEqual(opens[0]!.attributes, {
    "config.hash": fingerprint(on.config),
    cause: "swap",
    generation: 3,
    reason: "the core changed",
    "settings.hash": fingerprint(on.settings),
    "prompt.main.hash": fingerprint(on.mainPrompt),
    "prompt.executor.hash": fingerprint(on.executorPrompt),
  });
  assert.equal(opens[1]!.attributes.cause, "unsupervised");
  assert.notEqual(opens[1]!.attributes["prompt.main.hash"], opens[0]!.attributes["prompt.main.hash"], "an edited prompt shows as a new hash");
  assert.equal(opens[1]!.attributes["config.hash"], opens[0]!.attributes["config.hash"]);
  const stored = JSON.stringify(telemetry.getSpans());
  for (const text of ["secret-ish", "be Main", "be an Executor"]) assert.ok(!stored.includes(text), `no ${text} in telemetry`);
  assert.deepEqual(
    telemetry.getMetrics().map((row) => [row.name, row.attributes]),
    [
      ["pivot.process.opens", { cause: "swap" }],
      ["pivot.process.opens", { cause: "unsupervised" }],
    ],
  );
});

test("a change applied while running is recorded with what changed and the new fingerprints", async () => {
  const telemetry = new InMemoryTelemetryContext();
  await recordConfigChange(telemetry, "prompts", on);
  const [change] = telemetry.getSpans().filter((span) => span.name === CONFIG_CHANGE_SPAN);
  assert.equal(change?.attributes.what, "prompts");
  assert.equal(change?.attributes["prompt.executor.hash"], fingerprint(on.executorPrompt));
  assert.deepEqual(telemetry.getMetrics().map((row) => [row.name, row.attributes]), [["pivot.config.changes", { what: "prompts" }]]);
});

test("each applied change is recorded once: a repeat or the same settings in another key order records nothing", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const changes = createChangeRecorder(telemetry, { live: { thinkingLevel: "low", maxTurns: 3 }, prompts: { main: "m", executor: "e" } });
  await changes.settingsApplied({ maxTurns: 3, thinkingLevel: "low" });
  assert.equal(telemetry.getSpans().length, 0, "the settings it started with, in another key order");
  await changes.settingsApplied({ thinkingLevel: "low", maxTurns: 3, mainPromptSuffix: "m2" });
  assert.equal(telemetry.getSpans().length, 0, "a prompt apply passing the settings apply is not a settings change");
  await changes.settingsApplied({ thinkingLevel: "high", maxTurns: 3 });
  await changes.settingsApplied({ maxTurns: 3, thinkingLevel: "high" });
  await changes.promptsApplied({ main: "m2", executor: "e" });
  await changes.promptsApplied({ main: "m2", executor: "e" });
  const spans = telemetry.getSpans().filter((span) => span.name === CONFIG_CHANGE_SPAN);
  assert.deepEqual(spans.map((span) => span.attributes.what), ["settings", "prompts"]);
  assert.equal(spans[0]!.attributes["settings.hash"], fingerprint(canonicalJson({ thinkingLevel: "high", maxTurns: 3 })));
  assert.equal(spans[1]!.attributes["prompt.main.hash"], fingerprint("m2"));
  assert.equal(spans[1]!.attributes["settings.hash"], spans[0]!.attributes["settings.hash"], "the prompts change names the settings running with it");
});
