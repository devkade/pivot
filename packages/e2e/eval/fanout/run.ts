#!/usr/bin/env node
// F5's real-model A/B (.re0/iteration/v3-superagent-fanout/ab-real.md): the same scenes, `routing.fanout` off then
// on, scored for routing correctness and Main turns/tokens. Off: the real Main model decides every follow-up
// (packages/host's own `buildModels`/`openPiModels`/`loadPivotConfig`, the exact pattern packages/e2e/eval/status/run.ts
// already uses for Main). On: the real Executor model decides whether to absorb the follow-up or call `handback`;
// only a handback reaches the real Main model at all. Never part of `npm test`, and no package.json script runs it.
//
//   node packages/e2e/eval/fanout/run.ts --dry                         offline: scores synthetic observations, no model, no network
//   node packages/e2e/eval/fanout/run.ts --yes [--n 3] [--scene F01] [--out <dir>]
//   node packages/e2e/eval/fanout/run.ts --yes --variant v1-handback [--n 3] [--out <dir>]
//
// --yes calls the Main and Executor models configured in ~/.pivot/bot/config.json (PIVOT_CONFIG_PATH overrides),
// reading them only through `openPiModels`/`loadPivotConfig` exactly as the status eval does: nothing here writes to that
// directory, runs the live host, or touches Discord.
//
// --variant (.re0/iteration/v3-superagent-fanout/ab-real-wording.md): wording-only, `routing.fanout` on only (the
// Executor's own decision is the only thing a variant changes). v1-handback patches the handback tool's description
// the Executor's request carries; v2-instructions appends one sentence to the Executor's own agentProfile.instructions;
// v3-both does both. Neither edits packages/core/src (world.ts's own header says where and how). product/
// product-baseline instead run the real built-in Executor's own instructions (@pivot/core's builtinExecutorInstructions,
// imported, never copied), with and without the shipped sentence, so the sentence is measured against its real
// competition, not the fixture's one-line instructions.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SCENES, SCENES_VERSION, type Category, type Scene } from "./scenes.ts";
import { runScene, VARIANTS, type Observation, type RealModels, type Setting, type Variant, type VariantId } from "./world.ts";
import { scoreRun, summarize, type CategoryMetrics, type RunScore } from "./score.ts";

const CATEGORIES: readonly Category[] = ["continue", "new-ticket", "status-or-thanks", "cancel"];
const SETTINGS: readonly Setting[] = ["off", "on"];

const pct = (x: number | null): string => (x === null ? "-" : `${(100 * x).toFixed(0)}%`);
const cell = (r: { readonly k: number; readonly n: number; readonly p: number | null }): string => (r.n === 0 ? "-" : `${r.k}/${r.n} ${pct(r.p)}`);

function fakeObs(setting: Setting, mainCalls: string[], execCalls: string[]): Observation {
  const outputOf = (name: string | undefined) => ({ calls: name ? [{ name, args: {} }] : [], text: name ? "" : "ok" });
  return {
    setting,
    mainOutputs: mainCalls.map((name) => outputOf(name)),
    execOutputs: execCalls.map((name) => outputOf(name)),
    mainTokens: mainCalls.length * 100,
    execTokens: execCalls.length * 100,
    mainCapped: false,
    execCapped: false,
  };
}

// Self-check: the scorer's own logic, against observations built by hand (no model, no pivot). Checks that a "good"
// policy (the structurally correct move per category) scores "correct" on both settings, and that a "bad" policy
// (the opposite move) moves every cost counter the real run is meant to measure.
function runDry(): number {
  const failures: string[] = [];
  const scene = (category: Category): Scene => ({ id: "X", category, title: "x", ticketBrief: "b", followUp: "f" });

  const GOOD_MAIN: Readonly<Record<Category, string>> = { continue: "deliver", "new-ticket": "create_ticket", "status-or-thanks": "reply", cancel: "stop_ticket" };
  const BAD_MAIN: Readonly<Record<Category, string>> = { continue: "create_ticket", "new-ticket": "deliver", "status-or-thanks": "stop_ticket", cancel: "reply" };

  for (const category of CATEGORIES) {
    const goodOff = scoreRun(scene(category), fakeObs("off", [GOOD_MAIN[category]], []));
    if (goodOff.outcome !== "correct") failures.push(`${category} off, good Main move: expected correct, got ${goodOff.outcome}`);
    const badOff = scoreRun(scene(category), fakeObs("off", [BAD_MAIN[category]], []));
    if (badOff.outcome !== "off-mismatch") failures.push(`${category} off, bad Main move: expected off-mismatch, got ${badOff.outcome}`);

    const shouldHandBack = category !== "continue";
    const goodOn = scoreRun(scene(category), fakeObs("on", shouldHandBack ? ["deliver"] : [], shouldHandBack ? ["handback"] : ["report"]));
    if (goodOn.outcome !== "correct") failures.push(`${category} on, good Executor move: expected correct, got ${goodOn.outcome}`);
    const badOn = scoreRun(scene(category), fakeObs("on", [], shouldHandBack ? ["report"] : ["handback"]));
    const expectedBad = shouldHandBack ? "absorbed" : "wrongly-handed-back";
    if (badOn.outcome !== expectedBad) failures.push(`${category} on, bad Executor move: expected ${expectedBad}, got ${badOn.outcome}`);
  }

  console.log(`fanout eval self-check (dry): ${failures.length === 0 ? "passed" : `FAILED (${failures.length})`}`);
  for (const f of failures) console.log(`  ${f}`);
  return failures.length === 0 ? 0 : 1;
}

interface Row {
  readonly category: Category;
  readonly setting: Setting;
  readonly scenes: readonly string[];
  readonly scores: readonly RunScore[];
  readonly metrics: CategoryMetrics;
}

async function runReal(n: number, sceneId: string | undefined, outDir: string | undefined, variant: Variant | undefined): Promise<number> {
  const { buildModels, loadPivotConfig, openPiModels } = await import("@pivot/host");
  const config = await loadPivotConfig();
  const host = await buildModels(config, await openPiModels());
  const mainModel = host.models.getModel(host.mainModel.provider, host.mainModel.modelId);
  const executorModel = host.models.getModel(host.executorModel.provider, host.executorModel.modelId);
  if (!mainModel) throw new Error(`no model ${host.mainModel.provider}/${host.mainModel.modelId}`);
  if (!executorModel) throw new Error(`no model ${host.executorModel.provider}/${host.executorModel.modelId}`);
  const real: RealModels = { models: host.models, mainModel, executorModel, thinkingLevel: host.thinkingLevel };

  const scenes = sceneId ? SCENES.filter((s) => s.id === sceneId) : SCENES;
  if (scenes.length === 0) {
    console.error(`no scene ${sceneId}`);
    return 2;
  }

  // A variant only tests the Executor's own decision, so only `routing.fanout` on is run; `off` never reaches the
  // Executor and so cannot move. The baseline numbers (both settings) already exist in ab-real.md and are not rerun.
  const settings: readonly Setting[] = variant ? ["on"] : SETTINGS;
  const rows: Row[] = [];
  let calls = 0;
  for (const category of CATEGORIES) {
    const inCategory = scenes.filter((s) => s.category === category);
    if (inCategory.length === 0) continue;
    for (const setting of settings) {
      const scores: RunScore[] = [];
      for (const scene of inCategory) {
        for (let i = 0; i < n; i++) {
          const obs: Observation = await runScene(scene, setting, real, variant);
          const score = scoreRun(scene, obs);
          scores.push(score);
          calls += score.mainTurns + score.execTurns;
          console.log(`  ${scene.id} ${setting} run ${i + 1}/${n}: ${score.outcome} (main ${score.mainTurns}t/${score.mainTokens}tok, exec ${score.execTurns}t/${score.execTokens}tok)${score.capped ? " [capped]" : ""}`);
        }
      }
      rows.push({ category, setting, scenes: inCategory.map((s) => s.id), scores, metrics: summarize(scores) });
    }
  }

  const date = new Date().toISOString();
  const header = {
    mode: "real",
    variant: variant?.id ?? "baseline",
    mainModel: `${host.mainModel.provider}/${host.mainModel.modelId}`,
    executorModel: `${host.executorModel.provider}/${host.executorModel.modelId}`,
    thinkingLevel: host.thinkingLevel,
    scenesVersion: SCENES_VERSION,
    n,
    date,
    totalModelCalls: calls,
  };
  const dir = outDir ?? join(tmpdir(), "pivot-eval");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `fanout-${variant?.id ?? "baseline"}-${date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify({ header, rows: rows.map((r) => ({ category: r.category, setting: r.setting, scenes: r.scenes, metrics: r.metrics })) }, null, 2)}\n`);

  console.log(`\nfanout A/B (real): Main ${header.mainModel}, Executor ${header.executorModel}, thinking ${header.thinkingLevel}, scenes v${SCENES_VERSION}, n=${n}, variant ${header.variant}, ${date}`);
  console.log(`total model calls: ${calls}`);
  console.log("\nper category and setting");
  for (const row of rows) {
    const m = row.metrics;
    console.log(
      `${row.category.padEnd(18)} ${row.setting.padEnd(4)} correct ${cell(m.correct)} | absorbed ${cell(m.absorbed)} | wrongly-handed-back ${cell(m.wronglyHandedBack)} | off-mismatch ${cell(m.offMismatch)} | main ${m.avgMainTurns.toFixed(1)}t/${m.avgMainTokens.toFixed(0)}tok | exec ${m.avgExecTurns.toFixed(1)}t/${m.avgExecTokens.toFixed(0)}tok | capped ${m.cappedRuns}`,
    );
  }
  const offRows = rows.filter((r) => r.setting === "off").flatMap((r) => r.scores);
  const onRows = rows.filter((r) => r.setting === "on").flatMap((r) => r.scores);
  const sum = (scores: readonly RunScore[], pick: (s: RunScore) => number) => scores.reduce((s, score) => s + pick(score), 0);
  const avg = (scores: readonly RunScore[], pick: (s: RunScore) => number) => (scores.length === 0 ? 0 : sum(scores, pick) / scores.length);
  console.log("\noverall Main turns/tokens per setting");
  console.log(`off: ${avg(offRows, (s) => s.mainTurns).toFixed(2)} turns/run avg, ${sum(offRows, (s) => s.mainTokens)} tokens total over ${offRows.length} runs`);
  console.log(`on:  ${avg(onRows, (s) => s.mainTurns).toFixed(2)} turns/run avg, ${sum(onRows, (s) => s.mainTokens)} tokens total over ${onRows.length} runs`);
  console.log(`report: ${file}`);
  return 0;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      dry: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      n: { type: "string", default: "3" },
      scene: { type: "string" },
      out: { type: "string" },
      variant: { type: "string" },
    },
  });
  if (values.dry) return runDry();
  if (values.yes) {
    const n = Number(values.n);
    if (!Number.isInteger(n) || n < 1) {
      console.error(`--n must be a positive integer, got ${values.n}`);
      return 2;
    }
    let variant: Variant | undefined;
    if (values.variant !== undefined) {
      variant = VARIANTS[values.variant as VariantId];
      if (!variant) {
        console.error(`--variant must be one of ${Object.keys(VARIANTS).join(", ")}, got ${values.variant}`);
        return 2;
      }
    }
    return runReal(n, values.scene, values.out, variant);
  }
  console.error("usage: run.ts --dry | --yes [--n N] [--scene ID] [--out DIR]\nA real run calls the Main and Executor models and spends tokens: pass --yes. Without --dry or --yes nothing runs.");
  return 3;
}

process.exitCode = await main();
