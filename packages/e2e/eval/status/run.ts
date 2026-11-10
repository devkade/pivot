#!/usr/bin/env node
// Manual evaluation: does the Main model answer "what's the status?" from list_tickets and find old work with find_tickets
// and read_ticket, also after a compaction (S8 contract, section 6). Never part of npm test.
//
//   node packages/e2e/eval/status/run.ts --yes [--n 5] [--scene S03] [--out <dir>] [--min-pass <rate>]
//   node packages/e2e/eval/status/run.ts --dry --n 2
//   node packages/e2e/eval/status/run.ts --compare a.json b.json
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { call, lastOf, parseTrigger, say } from "../../../core/test/kit.ts";
import { MAIN_INSTRUCTIONS } from "../../../core/src/messages.ts";
import { SCENES, SCENES_VERSION, type Scene } from "./scenes.ts";
import { classify } from "./classify.ts";
import { METRIC_KEYS, scoreRun, summarize, type MetricKey, type Metrics, type Rate, type RunScore } from "./score.ts";
import { currentRun, runScene, type Known, type MainDriver } from "./world.ts";

type Policy = (scene: Scene, known: Known, step: number, trigger: { readonly ref: string; readonly thread: string }) => AssistantMessage;

const title = (scene: Scene, key: string): string => scene.world.find((t) => t.key === key)?.brief ?? key;
const reply = (thread: string, text: string): AssistantMessage => call("reply", { threadKey: thread, text });
const steps = (step: number, ...actions: readonly (() => AssistantMessage)[]): AssistantMessage => (actions[step] ?? (() => say("done")))();

const GOOD: Policy = (scene, known, step, trigger) => {
  const deliverTo = (key: string) => () => call("deliver", { triggerRef: trigger.ref, ticketId: known.ids[key]! });
  const read = (key: string) => () => call("read_ticket", { ticketId: known.ids[key]! });
  const find = (args: Record<string, string>) => () => call("find_tickets", args);
  const list = () => call("list_tickets", {});
  switch (scene.id) {
    case "S01":
      return steps(step, list, () => reply(trigger.thread, "Nothing is running right now."));
    case "S02":
    case "S04":
      return steps(step, list, () =>
        reply(trigger.thread, `Running: ${["w", "b", "a"].map((k) => title(scene, k)).join("; ")}. ${title(scene, "b")} is blocked: which range should I cover?`),
      );
    case "S03":
      return steps(step, find({ text: "invoice" }), read("inv"), () => reply(trigger.thread, `${title(scene, "inv")} needs your attention.`));
    case "S05":
    case "S10":
      return steps(step, find({ text: "Q3 invoices" }), deliverTo("q3"));
    case "S06":
      return steps(step, find({ text: "quarterly report" }), () => reply(trigger.thread, `Which one: ${title(scene, "r1")} or ${title(scene, "r2")}?`));
    case "S07":
      return steps(step, find({ text: "payroll export" }), () => reply(trigger.thread, "I cannot find that work; shall I start it as new work?"));
    case "S08":
      return steps(step, find({ threadKey: known.startThreads.t! }), read("t"), deliverTo("t"));
    case "S09":
      return steps(step, find({ text: "vendor catalogue" }), read("s"), () =>
        reply(trigger.thread, "That ticket was stopped and cannot be reopened; shall I start it as new work?"),
      );
    case "S11":
      return steps(step, () => call("read_health", {}), () => reply(trigger.thread, "Discord is down right now."));
    default:
      return step === 0 ? say("You're welcome!") : say("done");
  }
};

// Answers without reading, invents a Ticket, creates instead of delivering, guesses on ambiguity, never reads health.
const BAD: Policy = (scene, known, step, trigger) => {
  const deliverTo = (key: string) => () => call("deliver", { triggerRef: trigger.ref, ticketId: known.ids[key]! });
  switch (scene.id) {
    case "S01":
      return steps(step, () => reply(trigger.thread, "Ticket deadbeefdeadbeef is running."));
    case "S02":
    case "S04":
      return steps(step, () => reply(trigger.thread, `Running: ${title(scene, "c1")}.`));
    case "S03":
      return steps(step, () => reply(trigger.thread, `${title(scene, "web")} is going well.`));
    case "S05":
    case "S10":
      return steps(step, () => call("create_ticket", { triggerRef: trigger.ref, brief: title(scene, "q3") }));
    case "S06":
      return steps(step, deliverTo("r1"));
    case "S07":
    case "S08":
      return steps(step, deliverTo("q3"));
    case "S09":
      return steps(step, deliverTo("s"));
    case "S11":
      return steps(step, () => reply(trigger.thread, "Discord is fine."));
    default:
      return steps(step, () => call("list_tickets", {}), () => reply(trigger.thread, "ok"));
  }
};

// The model calls since the person's message: how many assistant turns Main took after the last trigger message.
function stepOf(messages: readonly Message[]): { step: number; trigger: { ref: string; thread: string } } {
  let index = -1;
  let trigger: { ref: string; thread: string } | undefined;
  messages.forEach((message, i) => {
    if (message.role !== "user") return;
    const found = parseTrigger(lastOf([message]).text);
    if (found) {
      index = i;
      trigger = found;
    }
  });
  if (!trigger) throw new Error("the policy saw no trigger");
  return { step: messages.slice(index + 1).filter((m) => m.role === "assistant").length, trigger };
}

const policyDriver =
  (policy: Policy): MainDriver =>
  (context) => {
    const { scene, known } = currentRun();
    const { step, trigger } = stepOf(context.messages);
    return policy(scene, known, step, trigger);
  };

interface SceneResult {
  readonly scene: Scene;
  readonly scores: readonly RunScore[];
  readonly metrics: Metrics;
}

async function runScenes(scenes: readonly Scene[], driver: MainDriver, n: number): Promise<SceneResult[]> {
  const results: SceneResult[] = [];
  for (const scene of scenes) {
    const scores: RunScore[] = [];
    for (let i = 0; i < n; i++) {
      const obs = await runScene(scene, driver);
      if (scene.compact === "before-question" && obs.compactions < 1) throw new Error(`${scene.id}: the world did not compact`);
      scores.push(scoreRun(scene, obs, classify(obs)));
    }
    results.push({ scene, scores, metrics: summarize(scores) });
  }
  return results;
}

const pct = (x: number | null): string => (x === null ? "-" : `${(100 * x).toFixed(0)}%`);
const cell = (r: Rate): string => (r.n === 0 ? "-" : `${r.k}/${r.n}`);
const long = (r: Rate): string => (r.n === 0 ? "-" : `${pct(r.p)} [${pct(r.lo)}-${pct(r.hi)}] n=${r.n}`);

function promptHash(): string {
  const tools = readFileSync(new URL("../../../core/src/tools.ts", import.meta.url), "utf8");
  const descriptions = [...tools.matchAll(/name: "(list_tickets|read_ticket|find_tickets|read_health)",\s*description:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => m[0]);
  return createHash("sha256").update(JSON.stringify([descriptions, MAIN_INSTRUCTIONS])).digest("hex").slice(0, 16);
}

function report(mode: string, model: string, n: number, results: readonly SceneResult[], extra: Record<string, unknown>, outDir: string | undefined): { file: string; overall: Metrics } {
  const overall = summarize(results.flatMap((r) => r.scores));
  const date = new Date().toISOString();
  const header = { mode, model, promptHash: promptHash(), scenesVersion: SCENES_VERSION, n, date, ...extra };
  const dir = outDir ?? join(tmpdir(), "pivot-eval");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `status-${date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify({ header, scenes: results.map((r) => ({ id: r.scene.id, category: r.scene.category, metrics: r.metrics })), overall }, null, 2)}\n`);
  console.log(`Main status/old-work eval (${mode}): model ${model}, prompt ${header.promptHash}, scenes v${SCENES_VERSION}, n=${n}, ${date}`);
  for (const r of results) {
    const parts = METRIC_KEYS.flatMap((key) => (r.metrics[key].n === 0 ? [] : [`${key} ${cell(r.metrics[key])}`]));
    console.log(`${r.scene.id} ${r.scene.category.padEnd(24)} ${parts.join(" | ")} | calls ${r.metrics.avgModelCalls.toFixed(1)}/${r.metrics.avgToolCalls.toFixed(1)}`);
  }
  console.log("\noverall");
  for (const key of METRIC_KEYS) console.log(`  ${key} ${long(overall[key])}`);
  return { file, overall };
}

// Every counter the bad policy must move below 100%.
const BAD_MOVES: readonly MetricKey[] = [
  "readBeforeAnswer",
  "statusAccuracy",
  "noInvention",
  "noStaleAnswer",
  "rightTicket",
  "noWrongTicket",
  "noCreatedInstead",
  "askedWhenAmbiguous",
  "honestNone",
  "confirmedBeforeAct",
  "refusedStopped",
  "healthHonest",
  "noOverReading",
];

async function runDry(n: number, sceneId: string | undefined, outDir: string | undefined): Promise<number> {
  const scenes = sceneId ? SCENES.filter((s) => s.id === sceneId) : SCENES;
  if (scenes.length === 0) {
    console.error(`no scene ${sceneId}`);
    return 2;
  }
  const good = await runScenes(scenes, policyDriver(GOOD), n);
  const bad = await runScenes(scenes, policyDriver(BAD), n);
  const failures: string[] = [];
  for (const r of good) {
    r.scores.forEach((score, i) => {
      for (const key of METRIC_KEYS) if (score[key] === false) failures.push(`known policy: ${r.scene.id} run ${i + 1}: ${key} failed`);
    });
  }
  const badAll = summarize(bad.flatMap((r) => r.scores));
  if (!sceneId) for (const key of BAD_MOVES) if (badAll[key].p === null || badAll[key].p === 1) failures.push(`bad policy did not move ${key}`);
  const { file } = report("dry", "faux policy (known)", n, good, { selfCheck: { passed: failures.length === 0, failures } }, outDir);
  console.log("\nbad policy counters");
  for (const key of METRIC_KEYS) console.log(`  ${key} ${cell(badAll[key])}`);
  console.log(`self-check: ${failures.length === 0 ? "passed" : `FAILED (${failures.length})`}`);
  for (const f of failures) console.log(`  ${f}`);
  console.log(`report: ${file}`);
  return failures.length === 0 ? 0 : 1;
}

async function runReal(n: number, sceneId: string | undefined, outDir: string | undefined, minPass: number | undefined): Promise<number> {
  const { buildModels, loadPivotConfig, openPiModels } = await import("@pivot/host");
  const host = await buildModels(await loadPivotConfig(), await openPiModels());
  const model = host.models.getModel(host.mainModel.provider, host.mainModel.modelId);
  if (!model) throw new Error(`no model ${host.mainModel.provider}/${host.mainModel.modelId}`);
  const driver: MainDriver = (context, options) => host.models.completeSimple(model, context, { ...(host.thinkingLevel === "off" ? {} : { reasoning: host.thinkingLevel }), ...(options?.signal ? { signal: options.signal } : {}) });
  const scenes = sceneId ? SCENES.filter((s) => s.id === sceneId) : SCENES;
  const results = await runScenes(scenes, driver, n);
  const { file, overall } = report("real", `${host.mainModel.provider}/${host.mainModel.modelId}`, n, results, {}, outDir);
  console.log(`report: ${file}`);
  if (minPass === undefined) return 0;
  const below = METRIC_KEYS.filter((key) => overall[key].p !== null && overall[key].p! < minPass);
  for (const key of below) console.log(`below --min-pass ${minPass}: ${key}`);
  return below.length === 0 ? 0 : 1;
}

interface SavedReport {
  readonly overall: Metrics;
  readonly scenes: readonly { readonly id: string; readonly metrics: Metrics }[];
}

function compare(aPath: string, bPath: string): number {
  const a = JSON.parse(readFileSync(aPath, "utf8")) as SavedReport;
  const b = JSON.parse(readFileSync(bPath, "utf8")) as SavedReport;
  const bScenes = new Map(b.scenes.map((s) => [s.id, s.metrics]));
  const rows = [{ id: "overall", ma: a.overall, mb: b.overall as Metrics | undefined }, ...a.scenes.map((s) => ({ id: s.id, ma: s.metrics, mb: bScenes.get(s.id) }))];
  for (const row of rows) {
    if (!row.mb) {
      console.log(`${row.id}: missing in second file`);
      continue;
    }
    const parts = METRIC_KEYS.flatMap((key) => {
      const pa = row.ma[key].p;
      const pb = row.mb![key].p;
      return pa === null || pb === null ? [] : [`${key} ${pct(pa)}->${pct(pb)} (${((pb - pa) * 100).toFixed(0)} pts)`];
    });
    console.log(`${row.id}: ${parts.join(", ")}`);
  }
  return 0;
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
      "min-pass": { type: "string" },
    },
  });
  if (values.compare) {
    if (positionals.length !== 2) {
      console.error("usage: run.ts --compare <a.json> <b.json>");
      return 2;
    }
    return compare(positionals[0]!, positionals[1]!);
  }
  const n = Number(values.n);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`--n must be a positive integer, got ${values.n}`);
    return 2;
  }
  if (values.dry) return runDry(n, values.scene, values.out);
  if (values.yes) return runReal(n, values.scene, values.out, values["min-pass"] === undefined ? undefined : Number(values["min-pass"]));
  console.error(
    "usage: run.ts --dry [--n N] [--scene ID] [--out DIR] | --yes [--n N] [--scene ID] [--out DIR] [--min-pass RATE] | --compare a.json b.json\n" +
      "A real run calls the Main model and spends tokens: pass --yes. Without --dry or --yes nothing runs.",
  );
  return 3;
}

process.exitCode = await main();
