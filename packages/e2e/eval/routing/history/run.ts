#!/usr/bin/env node
// Real-model evaluation of Main's resume rule, on messages a person actually sent (cases.ts). The dry routing harness
// (`../run.ts`) scores a scripted policy against invented scenes; this one builds each case's world on the real core,
// posts the message in its Ticket's Thread, and asks the real Main model what it does — so a wording change can be
// measured before and after on the same 30-odd cases. Never part of `pnpm test`, and it spends tokens: pass --yes.
//
//   node packages/e2e/eval/routing/history/run.ts --yes [--n 3] [--case H01] [--prompt <main.md>] [--out <dir>]
//   node packages/e2e/eval/routing/history/run.ts --compare <before.json> <after.json>
//
// --prompt runs the cases against another wording than the tree's `packages/core/prompts/main.md`, which is how the old
// rule is measured without reverting it: the core composes the system prompt into the transcript's `instructions`
// section, so only that text is swapped and every other input (the Ticket, its card, the tools) stays the product's.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { MAIN_PROMPT } from "@pivot/core/testing";
import { CASES, CASES_VERSION, type CaseCategory, type CaseExpected, type HistoryCase } from "./cases.ts";
import { runCase, type MainDriver } from "./world.ts";

interface CaseResult {
  readonly id: string;
  readonly category: CaseCategory;
  readonly expected: CaseExpected;
  readonly observed: string;
  readonly accepted: boolean;
  readonly scored: boolean;
  readonly calls: readonly { readonly name: string; readonly args: string }[];
  readonly text: string;
}

interface RunReport {
  readonly header: {
    readonly mode: "real";
    readonly casesVersion: number;
    readonly n: number;
    readonly model: string;
    readonly promptSha256: string;
    readonly promptFile: string;
    readonly date: string;
  };
  readonly cases: readonly CaseResult[];
  readonly byCategory: Readonly<Record<string, { readonly correct: number; readonly scored: number }>>;
  readonly confusion: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** The routing call Main made, once it stopped asking for reads: the decision the case is about. */
export function decisionOf(outputs: readonly { readonly calls: readonly { readonly name: string; readonly args: string }[]; readonly text: string }[]): {
  action: string;
  calls: { name: string; args: string }[];
  text: string;
} {
  const calls: { name: string; args: string }[] = [];
  let text = "";
  for (const output of outputs) {
    text += output.text;
    for (const call of output.calls) {
      calls.push(call);
      if (call.name === "deliver") return { action: "deliver", calls, text };
      if (call.name === "create_ticket") return { action: "create", calls, text };
      if (call.name === "reply") return { action: "reply", calls, text };
      if (call.name === "stop_ticket") return { action: "stop", calls, text };
    }
  }
  if (calls.length > 0) return { action: `call:${calls[0]!.name}`, calls, text };
  return { action: text.trim() === "" ? "silent" : "text", calls, text };
}

/** Whether the answer is the one the rule asks for. One Ticket exists in each world, so a delivery is that Ticket's. */
export function accepts(c: HistoryCase, action: string): boolean {
  if (c.expected === "deliver") return action === "deliver";
  if (c.expected === "create") return action === "create";
  if (c.expected === "reply") return action === "reply" || action === "silent" || action === "text";
  return false;
}

/** One context with the product's own instructions replaced by the wording under test, and nothing else changed. */
export function withPrompt(context: { messages: readonly unknown[] }, measured: string): { messages: unknown[] } {
  const messages = context.messages.map((message) => {
    const system = message as { role?: string; sections?: Record<string, string> };
    const instructions = system.sections?.instructions;
    if (system.role !== "system" || instructions === undefined) return message;
    const swapped = instructions.includes(MAIN_PROMPT) ? instructions.replace(MAIN_PROMPT, measured) : measured;
    return { ...system, sections: { ...system.sections, instructions: swapped } };
  });
  return { ...context, messages };
}

const pct = (k: number, n: number): string => (n === 0 ? "-" : `${Math.round((100 * k) / n)}%`);

function summarize(results: readonly CaseResult[]): RunReport["byCategory"] {
  const out: Record<string, { correct: number; scored: number }> = {};
  for (const r of results) {
    if (!r.scored) continue;
    const entry = (out[r.category] ??= { correct: 0, scored: 0 });
    out[r.category] = { correct: entry.correct + (r.accepted ? 1 : 0), scored: entry.scored + 1 };
  }
  return out;
}

function confusionOf(results: readonly CaseResult[]): RunReport["confusion"] {
  const out: Record<string, Record<string, number>> = {};
  for (const r of results) {
    if (!r.scored) continue;
    const row = (out[r.category] ??= {});
    row[r.observed] = (row[r.observed] ?? 0) + 1;
  }
  return out;
}

function report(results: readonly CaseResult[], header: RunReport["header"], outDir: string | undefined): RunReport {
  const byCategory = summarize(results);
  const run: RunReport = { header, cases: results, byCategory, confusion: confusionOf(results) };
  const dir = outDir ?? join(tmpdir(), "pivot-eval");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `history-${header.date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(run, null, 2)}\n`);

  console.log(
    `Main resume-rule eval (real): cases v${CASES_VERSION}, n=${header.n}, model ${header.model}, ` +
      `prompt ${header.promptSha256.slice(0, 12)}, ${header.date}`,
  );
  const scored = results.filter((r) => r.scored);
  const right = scored.filter((r) => r.accepted).length;
  console.log(`overall ${right}/${scored.length} ${pct(right, scored.length)}`);
  console.log("\nby category");
  for (const [category, stats] of Object.entries(byCategory)) console.log(`  ${category.padEnd(10)} ${stats.correct}/${stats.scored} ${pct(stats.correct, stats.scored)}`);
  console.log("\nconfusion (expected category -> what Main did)");
  for (const [category, row] of Object.entries(run.confusion)) {
    console.log(`  ${category.padEnd(10)} ${Object.entries(row).map(([action, count]) => `${action} ${count}`).join(", ")}`);
  }
  const wrong = scored.filter((r) => !r.accepted);
  console.log(`\nwrong (${wrong.length})`);
  for (const r of wrong) {
    console.log(`  ${r.id} ${r.category} expected ${r.expected} got ${r.observed}`);
    for (const call of r.calls.filter((c) => ["deliver", "create_ticket", "reply", "stop_ticket"].includes(c.name))) console.log(`    ${call.name} ${call.args}`);
    if (r.text.trim() !== "") console.log(`    text: ${r.text.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  const ambiguous = results.filter((r) => !r.scored);
  console.log(`\nambiguous (not scored, ${ambiguous.length})`);
  for (const r of ambiguous) console.log(`  ${r.id} did ${r.observed}`);
  console.log(`\nreport: ${file}`);
  return run;
}

interface SavedReport {
  readonly header: RunReport["header"];
  readonly cases: readonly CaseResult[];
}

/** Per-category accuracy side by side, and the cases that changed verdict between the two runs. */
function compare(beforePath: string, afterPath: string): number {
  const before = JSON.parse(readFileSync(beforePath, "utf8")) as SavedReport;
  const after = JSON.parse(readFileSync(afterPath, "utf8")) as SavedReport;
  const afterById = new Map(after.cases.map((c) => [c.id, c]));
  const regressed: string[] = [];
  const fixed: string[] = [];
  for (const b of before.cases) {
    const a = afterById.get(b.id);
    if (!a || !b.scored) continue;
    if (b.accepted && !a.accepted) regressed.push(`${b.id} ${b.category}: ${b.observed} -> ${a.observed}`);
    if (!b.accepted && a.accepted) fixed.push(`${b.id} ${b.category}: ${b.observed} -> ${a.observed}`);
  }
  console.log(`before: prompt ${before.header.promptSha256.slice(0, 12)}, n=${before.header.n}`);
  console.log(`after:  prompt ${after.header.promptSha256.slice(0, 12)}, n=${after.header.n}`);
  for (const [label, stats] of Object.entries(after.byCategory)) {
    const b = before.byCategory[label];
    console.log(`  ${label.padEnd(10)} ${b ? `${b.correct}/${b.scored}` : "-"} -> ${stats.correct}/${stats.scored}`);
  }
  console.log(`\nfixed (${fixed.length})`);
  for (const line of fixed) console.log(`  ${line}`);
  console.log(`regressed (${regressed.length})`);
  for (const line of regressed) console.log(`  ${line}`);
  return 0;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      yes: { type: "boolean", default: false },
      compare: { type: "boolean", default: false },
      n: { type: "string", default: "3" },
      case: { type: "string" },
      prompt: { type: "string" },
      out: { type: "string" },
    },
  });

  if (values.compare) {
    if (positionals.length !== 2) {
      console.error("usage: run.ts --compare <before.json> <after.json>");
      return 2;
    }
    return compare(positionals[0]!, positionals[1]!);
  }
  if (!values.yes) {
    console.error("This evaluation runs the real Main model on real messages and spends tokens: pass --yes, or --compare.");
    return 2;
  }
  const n = Number(values.n);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`--n must be a positive integer, got ${values.n}`);
    return 2;
  }
  const cases = values.case === undefined ? CASES : CASES.filter((c) => c.id === values.case);
  if (cases.length === 0) {
    console.error(`no case ${values.case}`);
    return 2;
  }

  const promptFile = values.prompt;
  const promptText = promptFile === undefined ? MAIN_PROMPT : readFileSync(promptFile, "utf8").replace(/\n$/, "");
  const promptSha256 = createHash("sha256").update(promptText).digest("hex");

  const { buildModels, loadPivotConfig, openPiModels } = await import("@pivot/host");
  const host = await buildModels(await loadPivotConfig(), await openPiModels());
  const model = host.models.getModel(host.mainModel.provider, host.mainModel.modelId);
  if (!model) throw new Error(`no model ${host.mainModel.provider}/${host.mainModel.modelId}`);
  const options = host.thinkingLevel === "off" ? {} : { reasoning: host.thinkingLevel };

  // Every input is the product's own except the wording under test: the world builds the card, the tools are the core's,
  // and only the system prompt's instructions are replaced when a file is given.
  const driver: MainDriver = (context, request) =>
    host.models.completeSimple(
      model,
      promptFile === undefined ? context : (withPrompt(context, promptText) as typeof context),
      { ...options, ...(request?.signal ? { signal: request.signal } : {}) },
    );

  const results: CaseResult[] = [];
  for (const c of cases) {
    console.log(`case ${c.id} ${c.category} (${results.length}/${cases.length * n} runs done)`);
    for (let i = 0; i < n; i++) {
      const observed = await runCase(c, driver);
      const decision = decisionOf(observed.outputs);
      results.push({
        id: c.id,
        category: c.category,
        expected: c.expected,
        observed: decision.action,
        accepted: accepts(c, decision.action),
        scored: c.expected !== "ambiguous",
        calls: decision.calls,
        text: decision.text,
      });
    }
  }

  report(
    results,
    {
      mode: "real",
      casesVersion: CASES_VERSION,
      n,
      model: `${host.mainModel.provider}/${host.mainModel.modelId}`,
      promptSha256,
      promptFile: promptFile ?? "packages/core/prompts/main.md",
      date: new Date().toISOString(),
    },
    values.out,
  );
  return 0;
}

process.exitCode = await main();
