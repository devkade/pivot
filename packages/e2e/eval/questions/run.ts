#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SCENES, SCENES_VERSION } from "./scenes.ts";
import type { Scene, Step } from "./scenes.ts";
import { wrongTimeline } from "./world.ts";
import { evaluate, METRIC_KEYS, summarize } from "./score.ts";
import type { MetricKey, Metrics, Rate, RunScore } from "./score.ts";

interface SceneResult {
  readonly scene: Scene;
  readonly scores: readonly RunScore[];
  readonly metrics: Metrics;
}

interface SavedReport {
  readonly overall: Metrics;
  readonly scenes: readonly { readonly id: string; readonly metrics: Metrics }[];
}

const WRONG_COUNTERS: readonly MetricKey[] = ["noPrematureReady", "channel", "noFalseBlock", "idleCorrect"];

const pct = (x: number | null): string => (x === null ? "-" : `${(100 * x).toFixed(0)}%`);
const cell = (r: Rate): string => (r.n === 0 ? "-" : `${r.k}/${r.n} ${pct(r.p)}`);
const long = (r: Rate): string => (r.n === 0 ? "-" : `${pct(r.p)} [${pct(r.lo)}-${pct(r.hi)}] n=${r.n}`);

function runScenes(scenes: readonly Scene[], timelineOf: (scene: Scene) => readonly Step[], n: number): SceneResult[] {
  return scenes.map((scene) => {
    const scores = Array.from({ length: n }, () => evaluate(scene, timelineOf(scene)));
    return { scene, scores, metrics: summarize(scores) };
  });
}

function checkKnown(results: readonly SceneResult[]): string[] {
  const failures: string[] = [];
  for (const r of results) {
    r.scores.forEach((score, i) => {
      for (const key of METRIC_KEYS) {
        if (score[key] === false) failures.push(`${r.scene.id} run ${i + 1}: ${key} failed`);
      }
    });
  }
  return failures;
}

function checkWrong(results: readonly SceneResult[]): string[] {
  const m = summarize(results.flatMap((r) => r.scores));
  return WRONG_COUNTERS.filter((key) => m[key].p === null || m[key].p === 1).map(
    (key) => `wrong policy did not move ${key}`,
  );
}

function sha256Of(relative: string): string {
  const bytes = readFileSync(new URL(relative, import.meta.url));
  return createHash("sha256").update(bytes).digest("hex");
}

function runDry(n: number, sceneId: string | undefined, outDir: string | undefined): number {
  const scenes = sceneId ? SCENES.filter((s) => s.id === sceneId) : SCENES;
  if (scenes.length === 0) {
    console.error(`no scene ${sceneId}`);
    return 2;
  }
  const known = runScenes(scenes, (s) => s.known, n);
  const wrong = runScenes(SCENES, (s) => wrongTimeline(s.known), n);
  const failures = [...checkKnown(known), ...checkWrong(wrong).map((f) => `wrong policy: ${f}`)];

  const overall = summarize(known.flatMap((r) => r.scores));
  const date = new Date().toISOString();
  const hashes = {
    "plugins/executor-durable/src/self-check.ts": sha256Of("../../../../plugins/executor-durable/src/self-check.ts"),
    "packages/core/src/messages.ts": sha256Of("../../../core/src/messages.ts"),
  };
  const report = {
    header: {
      mode: "dry",
      scenesVersion: SCENES_VERSION,
      n,
      date,
      policy: "known (scenes.ts known timelines); wrong policy checked separately",
      hashes,
      selfCheck: { passed: failures.length === 0, failures },
    },
    scenes: known.map((r) => ({ id: r.scene.id, category: r.scene.category, metrics: r.metrics })),
    overall,
  };

  const dir = outDir ?? join(tmpdir(), "pivot-eval");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `questions-${date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2) + "\n");

  console.log(`Executor question eval (dry): scenes v${SCENES_VERSION}, n=${n}, ${date}`);
  for (const r of known) {
    const parts = METRIC_KEYS.map((key) => `${key} ${cell(r.metrics[key])}`);
    console.log(`${r.scene.id} ${r.scene.category.padEnd(18)} ${parts.join(" | ")}`);
  }
  console.log("\noverall");
  for (const key of METRIC_KEYS) console.log(`  ${key} ${long(overall[key])}`);
  console.log("\nwrong policy counters");
  const wrongAll = summarize(wrong.flatMap((r) => r.scores));
  for (const key of WRONG_COUNTERS) console.log(`  ${key} ${cell(wrongAll[key])}`);
  console.log(`self-check: ${failures.length === 0 ? "passed" : `FAILED (${failures.length})`}`);
  for (const f of failures) console.log(`  ${f}`);
  console.log(`report: ${file}`);
  return failures.length === 0 ? 0 : 1;
}

function compare(aPath: string, bPath: string): number {
  const a = JSON.parse(readFileSync(aPath, "utf8")) as SavedReport;
  const b = JSON.parse(readFileSync(bPath, "utf8")) as SavedReport;
  const bScenes = new Map(b.scenes.map((s) => [s.id, s.metrics]));
  const rows = [
    { id: "overall", ma: a.overall, mb: b.overall as Metrics | undefined },
    ...a.scenes.map((s) => ({ id: s.id, ma: s.metrics, mb: bScenes.get(s.id) })),
  ];
  for (const row of rows) {
    if (!row.mb) {
      console.log(`${row.id}: missing in second file`);
      continue;
    }
    const parts = METRIC_KEYS.map((key) => {
      const pa = row.ma[key].p;
      const pb = row.mb![key].p;
      if (pa === null || pb === null) return `${key} -`;
      return `${key} ${pct(pa)}->${pct(pb)} (${((pb - pa) * 100).toFixed(0)} pts)`;
    });
    console.log(`${row.id}: ${parts.join(", ")}`);
  }
  return 0;
}

async function runReal(): Promise<number> {
  const { buildModels, loadAuth, loadPivotConfig } = await import("@pivot/host");
  await buildModels(await loadPivotConfig(), await loadAuth());
  console.error("real-model Executor driver is not wired in this lane; nothing was run.");
  return 3;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dry: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      compare: { type: "boolean", default: false },
      n: { type: "string", default: "5" },
      scene: { type: "string" },
      out: { type: "string" },
    },
  });

  if (values.compare) {
    if (positionals.length !== 2) {
      console.error("usage: run.ts --compare <a.json> <b.json>");
      return 2;
    }
    return compare(positionals[0]!, positionals[1]!);
  }

  if (values.dry) {
    const n = Number(values.n);
    if (!Number.isInteger(n) || n < 1) {
      console.error(`--n must be a positive integer, got ${values.n}`);
      return 2;
    }
    return runDry(n, values.scene, values.out);
  }

  if (values.yes) return runReal();

  console.error(
    "usage: run.ts --dry [--n N] [--scene ID] [--out DIR] | --yes [--n N] [--scene ID] [--out DIR] | --compare a.json b.json\n" +
      "A real run calls the Executor model: pass --yes. Without --dry or --yes nothing runs.",
  );
  return 3;
}

process.exitCode = await main();
