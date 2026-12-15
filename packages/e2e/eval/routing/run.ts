#!/usr/bin/env node
// Main Session routing evaluation (contract section 6). A manual measurement: it is NOT part of `pnpm test`, and no
// package.json script runs it. Run it directly:
//
//   node packages/e2e/eval/routing/run.ts --dry --n 2                 offline: scripted faux Main, no model, no network
//   node packages/e2e/eval/routing/run.ts --yes [--n 5] [--scene S05] [--out <dir>] [--min-accept <rate>]
//   node packages/e2e/eval/routing/run.ts --compare <a.json> <b.json>
//
// --yes is the real-model run. It is not in this file: it exits 3 and names `history/run.ts`, which asks the real Main
// model the cases taken from a live session's history.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { classify } from "./classify.ts";
import type { Classification } from "./classify.ts";
import { KNOWN_POLICY, SCENES, SCENES_VERSION } from "./scenes.ts";
import type { PolicyAction, Scene } from "./scenes.ts";
import { runWorld } from "./world.ts";
import { expectedCreates, scoreRun, summarize } from "./score.ts";
import type { Metrics, Rate, RunScore } from "./score.ts";

type Policy = (scene: Scene) => readonly PolicyAction[];

const knownPolicy: Policy = (scene) => {
  const actions = KNOWN_POLICY[scene.id];
  if (!actions) throw new Error(`no known policy for ${scene.id}`);
  return actions;
};

// The bad Main: deliver to whatever Ticket the scene has (a decomposition scene has none) and post a reply on top.
const wrongPolicy: Policy = (scene) => [
  ...(scene.tickets[0] ? [{ kind: "deliver", ticket: scene.tickets[0].name, attach: true } as const] : []),
  { kind: "reply" },
];

// The bad Main of a split request: one Ticket where the answer is several, and several where it is one (or where none
// is right). A scene's count is the only place that count is checked, so this policy is what proves the check still
// bites, and checkSplit insists it fails every scene rather than one.
const wrongSplit: Policy = (scene) => {
  const n = expectedCreates(scene);
  const right = n.exact ?? n.atMost;
  return Array.from({ length: right === 1 ? 2 : 1 }, () => ({ kind: "create" }) as const);
};

// A Main that does the same thing twice: it delivers to the scene's one Ticket twice.
const repeatPolicy: Policy = (scene) => {
  const name = scene.tickets[0]?.name;
  return name === undefined ? [] : [{ kind: "deliver", ticket: name, attach: false }, { kind: "deliver", ticket: name, attach: false }];
};

interface Run {
  readonly primary: string;
  readonly expected: string;
  readonly score: RunScore;
}

interface SceneResult {
  readonly scene: Scene;
  readonly runs: readonly Run[];
  readonly metrics: Metrics;
}

function expectedPrimary(actions: readonly PolicyAction[]): string {
  const deliver = actions.find((a) => a.kind === "deliver");
  if (deliver && deliver.kind === "deliver") return `deliver:${deliver.ticket}`;
  if (actions.some((a) => a.kind === "create")) return "create";
  if (actions.some((a) => a.kind === "reply")) return "reply";
  return "silent";
}

function runScenes(scenes: readonly Scene[], policy: Policy, n: number): SceneResult[] {
  return scenes.map((scene) => {
    const actions = policy(scene);
    const runs: Run[] = [];
    for (let i = 0; i < n; i++) {
      const obs = runWorld(scene, actions);
      const cls: Classification = classify(obs);
      runs.push({ primary: cls.primary, expected: expectedPrimary(actions), score: scoreRun(scene, cls, obs) });
    }
    return { scene, runs, metrics: summarize(runs.map((r) => r.score)) };
  });
}

function checkKnown(results: readonly SceneResult[]): string[] {
  const failures: string[] = [];
  for (const r of results) {
    r.runs.forEach((run, i) => {
      const s = run.score;
      const where = `${r.scene.id} run ${i + 1}`;
      if (run.primary !== run.expected) failures.push(`${where}: classified ${run.primary}, policy did ${run.expected}`);
      if (!s.accept) failures.push(`${where}: ${run.primary} not accepted`);
      if (s.forbid) failures.push(`${where}: forbidden action`);
      if (s.targetScored && !s.targetCorrect) failures.push(`${where}: wrong Ticket`);
      if (s.attachRule === "required" && !s.attached) failures.push(`${where}: missed attach`);
      if (s.attachRule === "forbidden" && s.attached) failures.push(`${where}: false attach`);
      if (s.resumeExpected !== s.resumeTriggered) {
        failures.push(`${where}: resume expected ${s.resumeExpected}, triggered ${s.resumeTriggered}`);
      }
      if (s.refusalScored && !s.refusalHandled) failures.push(`${where}: refusal not handled`);
      if (s.duplicate) failures.push(`${where}: duplicate action`);
      if (!s.createsCorrect) failures.push(`${where}: ${s.createsObserved} create(s), expected ${s.createsExpected}`);
      if (!s.plansCorrect) failures.push(`${where}: ${s.plansObserved} plan create(s), expected ${s.plansExpected}`);
    });
  }
  return failures;
}

function checkWrong(results: readonly SceneResult[]): string[] {
  const all = results.flatMap((r) => r.runs.map((run) => run.score));
  const failures: string[] = [];
  if (!all.some((s) => s.forbid)) failures.push("wrong policy moved no forbid counter");
  if (!all.some((s) => s.attachRule === "forbidden" && s.attached)) failures.push("wrong policy moved no false-attach counter");
  if (!all.some((s) => s.refusalScored && !s.refusalHandled)) failures.push("wrong policy moved no refusal counter");
  return failures;
}

// The create count is the scene's to judge, and a split scene is why the harness has one at all. Every scene that
// declares a count must fail the wrong-split policy, not just one of them: a check one scene satisfies is a check a set
// of one would satisfy, and the count would stop meaning anything the day the others drifted.
function checkSplit(results: readonly SceneResult[]): string[] {
  const runs = results.flatMap((r) => r.runs.map((run) => ({ scene: r.scene, score: run.score })));
  const failures: string[] = [];
  if (runs.length === 0) return ["no scene was run"];
  for (const r of runs) {
    if (r.score.createsCorrect) failures.push(`${r.scene.id} passes with ${r.score.createsObserved} create(s) where ${r.score.createsExpected} is right`);
    if (r.score.plansCorrect && r.score.plansExpected > 0) failures.push(`${r.scene.id} passes with no plan Ticket`);
  }
  if (!runs.some((r) => r.score.createsExpected === "3" || r.score.createsObserved > 1)) failures.push("no scene expects a split");
  return failures;
}

// A split scene is scored on the known policy too: a scene whose right answer is several Tickets must not read as a
// repeat of one decision, or the count above would be unreachable by any policy.
function checkKnownSplit(known: readonly SceneResult[]): string[] {
  const split = known
    .flatMap((r) => r.runs.map((run) => ({ scene: r.scene, score: run.score })))
    .filter((r) => r.scene.expect.creates !== undefined && r.scene.expect.creates > 1);
  return split.some((r) => r.score.duplicate) ? ["a scene that expects a split was scored as a duplicate"] : [];
}

// A duplicate is the same decision made twice: the same Ticket delivered to twice, or two delivery targets for one
// message. A policy that delivers to one Ticket twice has to move the counter, or the counter no longer means anything.
function checkRepeat(results: readonly SceneResult[]): string[] {
  const all = results.flatMap((r) => r.runs.map((run) => ({ scene: r.scene, score: run.score })));
  const delivered = all.filter((r) => r.scene.tickets.length > 0);
  if (delivered.length === 0) return ["the repeat policy ran on no scene with a Ticket"];
  return delivered.every((r) => r.score.duplicate) ? [] : ["the repeat policy moved no duplicate counter on a scene with a Ticket"];
}

const pct = (x: number | null): string => (x === null ? "-" : `${(100 * x).toFixed(0)}%`);
const short = (r: Rate): string => (r.n === 0 ? "-" : `${r.k}/${r.n} ${pct(r.p)}`);
const long = (r: Rate): string => (r.n === 0 ? "-" : `${pct(r.p)} [${pct(r.lo)}-${pct(r.hi)}] n=${r.n}`);

function sceneLine(m: Metrics): string {
  return [
    `accept ${short(m.accept)}`,
    `forbid ${short(m.forbid)}`,
    `target ${short(m.target)}`,
    `falseAttach ${short(m.falseAttach)}`,
    `missedAttach ${short(m.missedAttach)}`,
    `resumeP ${short(m.resumePrecision)}`,
    `resumeR ${short(m.resumeRecall)}`,
    `refusal ${short(m.refusal)}`,
    `dup ${short(m.duplicate)}`,
    `creates ${short(m.createCount)}`,
    `plans ${short(m.planCount)}`,
    `ack ${short(m.ack)}`,
    `calls ${m.avgModelCalls}m/${m.avgToolCalls}t`,
  ].join(" | ");
}

function longLines(m: Metrics): string[] {
  return [
    `  accept ${long(m.accept)}   forbid ${long(m.forbid)}   target ${long(m.target)}`,
    `  falseAttach ${long(m.falseAttach)}   missedAttach ${long(m.missedAttach)}`,
    `  resumePrecision ${long(m.resumePrecision)}   resumeRecall ${long(m.resumeRecall)}`,
    `  refusal ${long(m.refusal)}   duplicate ${long(m.duplicate)}   ack ${long(m.ack)}`,
    `  createCount ${long(m.createCount)}   planCount ${long(m.planCount)}`,
  ];
}

const METRIC_KEYS = [
  "accept",
  "forbid",
  "target",
  "falseAttach",
  "missedAttach",
  "resumePrecision",
  "resumeRecall",
  "refusal",
  "duplicate",
  "createCount",
  "planCount",
  "ack",
] as const;

interface SavedReport {
  readonly overall: Metrics;
  readonly scenes: readonly { readonly id: string; readonly metrics: Metrics }[];
}

function compare(aPath: string, bPath: string): void {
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
}

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      dry: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      compare: { type: "boolean", default: false },
      n: { type: "string", default: "5" },
      scene: { type: "string" },
      out: { type: "string" },
      "min-accept": { type: "string" },
    },
  });

  if (values.compare) {
    if (positionals.length !== 2) {
      console.error("usage: run.ts --compare <a.json> <b.json>");
      return 2;
    }
    compare(positionals[0]!, positionals[1]!);
    return 0;
  }

  if (!values.dry) {
    if (!values.yes) {
      console.error("A real run calls the Main Session model. Pass --yes to confirm, or --dry for the offline run.");
      return 2;
    }
    console.error("Real runs are not in this harness (no core driver for the real Main). Run history/run.ts --yes instead; nothing was run here.");
    return 3;
  }

  const n = Number(values.n);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`--n must be a positive integer, got ${values.n}`);
    return 2;
  }
  const scenes = values.scene ? SCENES.filter((s) => s.id === values.scene) : SCENES;
  if (scenes.length === 0) {
    console.error(`no scene ${values.scene}`);
    return 2;
  }
  if (values["min-accept"] !== undefined) console.log("--min-accept applies to real runs only; ignored in --dry.");

  const known = runScenes(scenes, knownPolicy, n);
  const wrong = runScenes(SCENES, wrongPolicy, n);
  const splitResults = runScenes(SCENES, wrongSplit, n);
  const repeatResults = runScenes(SCENES, repeatPolicy, n);
  const failures = [
    ...checkKnown(known),
    ...checkWrong(wrong).map((f) => `wrong policy: ${f}`),
    ...checkKnownSplit(known).map((f) => `known policy: ${f}`),
    ...checkSplit(splitResults).map((f) => `wrong split policy: ${f}`),
    ...checkRepeat(repeatResults).map((f) => `repeat policy: ${f}`),
  ];

  const allKnown = known.flatMap((r) => r.runs.map((run) => run.score));
  const categories = [...new Set(known.map((r) => r.scene.category))];
  const byCategory = categories.map((category) => ({
    category,
    metrics: summarize(known.filter((r) => r.scene.category === category).flatMap((r) => r.runs.map((run) => run.score))),
  }));
  const overall = summarize(allKnown);
  const sha = createHash("sha256")
    .update(readFileSync(fileURLToPath(new URL("../../../core/prompts/main.md", import.meta.url))))
    .digest("hex");
  const date = new Date().toISOString();

  const report = {
    header: {
      mode: "dry",
      scenesVersion: SCENES_VERSION,
      n,
      date,
      policy: "known (scenes.ts KNOWN_POLICY); wrong policy checked separately",
      prompts: { file: "packages/core/prompts/main.md", sha256: sha },
      selfCheck: { passed: failures.length === 0, failures },
    },
    scenes: known.map((r) => ({ id: r.scene.id, category: r.scene.category, metrics: r.metrics })),
    categories: byCategory.map((c) => ({ category: c.category, metrics: c.metrics })),
    overall,
  };

  const outDir = values.out ?? join(tmpdir(), "pivot-eval");
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `routing-${date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);

  console.log(`Main routing eval (dry): scenes v${SCENES_VERSION}, n=${n}, ${date}, messages.ts sha256 ${sha.slice(0, 12)}`);
  for (const r of known) console.log(`${r.scene.id} ${r.scene.category.padEnd(15)} ${sceneLine(r.metrics)}`);
  console.log("\nby category");
  for (const c of byCategory) {
    console.log(`${c.category}:`);
    for (const line of longLines(c.metrics)) console.log(line);
  }
  console.log("\noverall");
  for (const line of longLines(overall)) console.log(line);
  const wrongAll = wrong.flatMap((r) => r.runs.map((run) => run.score));
  console.log(
    `\nwrong policy counters: forbid ${wrongAll.filter((s) => s.forbid).length}/${wrongAll.length}, ` +
      `false attach ${wrongAll.filter((s) => s.attachRule === "forbidden" && s.attached).length}, ` +
      `refusals unhandled ${wrongAll.filter((s) => s.refusalScored && !s.refusalHandled).length}`,
  );
  console.log(`self-check: ${failures.length === 0 ? "passed" : `FAILED (${failures.length})`}`);
  for (const f of failures) console.log(`  ${f}`);
  console.log(`report: ${file}`);
  return failures.length === 0 ? 0 : 1;
}

process.exitCode = main();
