#!/usr/bin/env node
// The codemode experiment's A/B (`.scratch/codemode/issues/01`, acceptance 4): the same four Tickets, the same Executor
// model, `executors.builtin.codemode` off and then on, scored on completion, turns, tokens, cache-read share and wall time.
// Never part of `npm test`, and no package.json script runs it.
//
//   node packages/e2e/eval/codemode/run.ts --dry                      offline: a scripted Executor, no model, no network
//   node packages/e2e/eval/codemode/run.ts --yes [--n 2] [--budget 3] [--turns 30] [--out <dir>]
//
// --yes calls the Executor model configured in ~/.pivot/bot/config.json (PIVOT_CONFIG_PATH overrides), read through
// `loadPivotConfig`/`openPiModels`/`buildModels` exactly as the other evals do. Main is scripted (create the Ticket, answer the
// report) so no Main token is spent and the A/B measures the Executor alone. Nothing here writes to that directory, runs the
// live host, or touches Discord.
//
// A Ticket counts as completed only when its own verifier passes (tickets.ts): "the model said ready" is not the score.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AssistantMessage, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { call, CONSOLE_SOURCE, consoleTrigger, parseTrigger, say, scripted, withPivot, workDirEnv } from "../../../core/test/kit.ts";
import { ticketIdOf } from "../../../core/src/ids.ts";
import { LONG_TICKETS, TICKETS, TOOLS_TICKETS, type TicketSpec } from "./tickets.ts";

// A Ticket is terminal when its stage says so; the spans are a convenience, not the score.
const TERMINAL = ["completed", "failed", "dropped", "stopped", "faulted"];
async function waitTerminal(core: { read: (query: { readonly kind: "ticket"; readonly ticketId: string }) => Promise<{ readonly stage?: string } | undefined> }, ticketId: string, budgetMs: number): Promise<string | undefined> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const view = await core.read({ kind: "ticket", ticketId });
    if (view?.stage !== undefined && TERMINAL.includes(view.stage)) return view.stage;
    if (Date.now() > deadline) return view?.stage;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

const pct = (x: number | null): string => (x === null ? "-" : `${(100 * x).toFixed(0)}%`);
// A request's whole prompt is uncached input plus what the provider read from and wrote to its cache. Counting only
// `input` is what once read as "+266%" in a report: the cache had absorbed the rest. Kept as functions so --dry can test
// the arithmetic without a model.
const promptOf = (u: { readonly input: number; readonly cacheRead: number; readonly cacheWrite: number }): number => u.input + u.cacheRead + u.cacheWrite;
const shareOf = (u: { readonly input: number; readonly cacheRead: number; readonly cacheWrite: number }): number | null => {
  const prompt = promptOf(u);
  return prompt === 0 ? null : u.cacheRead / prompt;
};
const usd = (x: number): string => (x === 0 ? "$0" : `$${x.toFixed(3)}`);
const ms = (x: number): string => `${(x / 1000).toFixed(1)}s`;

interface Usage {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  wallMs: number;
  capped: boolean;
}

const fresh = (): Usage => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, wallMs: 0, capped: false });

interface Row {
  readonly arm: "off" | "on";
  readonly ticket: string;
  readonly completed: boolean;
  readonly verified: boolean;
  readonly turns: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  // Everything the request carried: uncached input + what the provider read from and wrote to its cache.
  readonly prompt: number;
  readonly cacheShare: number | null;
  readonly wallMs: number;
  readonly cost: number;
}

// The Executor as the harness sees it: every turn is one real model call, and its usage is the provider's own. A turn cap
// bounds the worst case in both arms, so a model that never stops cannot spend the whole budget.
function realExecutor(model: Model<string>, models: { completeSimple: (model: Model<string>, context: TranscriptContext, options?: SimpleStreamOptions) => Promise<AssistantMessage> }, usage: Usage, cap: number) {
  const exec = {
    calls: [] as never[],
    async whenCalls(): Promise<void> {},
    async factory(context: TranscriptContext, options: SimpleStreamOptions | undefined): Promise<AssistantMessage> {
      if (usage.calls >= cap) {
        usage.capped = true;
        return say("(turn cap reached; stopping here)");
      }
      usage.calls += 1;
      const started = Date.now();
      const message = await models.completeSimple(model, context, { ...(options?.signal ? { signal: options.signal } : {}) });
      usage.wallMs += Date.now() - started;
      usage.input += message.usage.input;
      usage.output += message.usage.output;
      usage.cacheRead += message.usage.cacheRead;
      usage.cacheWrite += message.usage.cacheWrite;
      usage.cost += message.usage.cost?.total ?? 0;
      return message;
    },
  };
  return exec as never;
}

// A scripted Executor for --dry: it does each Ticket with two to three bash calls and reports ready, so the harness,
// the verifiers and the metrics are exercised without a model.
function dryExecutor(ticket: TicketSpec) {
  return scripted((last, index) => {
    const steps: Record<string, readonly string[]> = {
      numbers: ["seq 1 100 > numbers.txt", "wc -l numbers.txt"],
      greet: ["printf '#!/bin/sh\\necho \"hello, $1\"\\n' > greet.sh", "chmod +x greet.sh", "bash greet.sh world"],
      trio: ["for n in a b c; do echo $n.txt > $n.txt; done", "cat a.txt b.txt c.txt | sort"],
      csv: ["printf 'name,score\\nann,1\\nbob,2\\ncy,3\\n' > data.csv", "tail -n +2 data.csv | wc -l | tr -d ' ' > count.txt", "cat count.txt"],
      sweep: ["mkdir -p out && for f in in/*.txt; do echo $(( $(cat $f) * 2 )) > out/$(basename $f); done", "ls out | wc -l"],
      search: ["grep -rl NEEDLE notes/ > found.txt && cat found.txt"],
      edits: [
        "for f in src/*.txt; do sed -i '' 's/ teh / the /' $f; done",
        "grep -l ' teh ' src/*.txt || echo none-left",
      ],
      images: [
        "printf '01.png red red\\n02.png red red\\n03.png red red\\n04.png green no-red\\n05.png green no-red\\n06.png green no-red\\n07.png blue no-red\\n08.png blue no-red\\n09.png blue no-red\\n10.png grey no-red\\n11.png grey no-red\\n12.png grey no-red\\n' > report.txt",
        "wc -l report.txt",
      ],
    };
    const commands = steps[ticket.id]!;
    if (index < commands.length) return call("bash", { command: commands[index]! });
    if (last.role !== "toolResult") return call("bash", { command: "true" });
    return call("report", { state: "ready", text: `${ticket.id} done`, evidence: last.text.slice(0, 120) });
  });
}

// A scripted Executor that claims success without doing the work: the dry run's negative control.
function lazyExecutor() {
  return scripted(() => call("report", { state: "ready", text: "done", evidence: "looks fine" }));
}

const args = parseArgs({
  options: {
    dry: { type: "boolean" },
    yes: { type: "boolean" },
    n: { type: "string" },
    set: { type: "string" },
    explain: { type: "boolean" },
    budget: { type: "string" },
    turns: { type: "string" },
    out: { type: "string" },
  },
});

if (args.values.set !== undefined && !["short", "long", "tools"].includes(args.values.set)) {
  console.error(`unknown --set ${args.values.set}; use short, long or tools`);
  process.exit(2);
}
const setName = args.values.set === "long" ? "long" : args.values.set === "tools" ? "tools" : "short";
const set = setName === "long" ? LONG_TICKETS : setName === "tools" ? TOOLS_TICKETS : TICKETS;
const count = args.values.n === undefined ? set.length : Math.max(1, Math.min(set.length, Number(args.values.n)));
const tickets = set.slice(0, count);
console.log(`codemode A/B (${setName} set): ${tickets.map((t) => t.id).join(", ")} (off, then on)`);

// --explain: what codemode adds to every request, counted without a model. The two pieces are the tool declaration the
// provider sends (description + JSON schema) and the prompt section that re-declares every callable tool for scripts.
if (args.values.explain) {
  const { builtinExecutorExtensions } = await import("../../../core/src/builtin-executor.ts");
  const { pivotExtension: bashPackage } = await import("@pivot/coding-tools");
  const { createFakeHostServices } = await import("@pivot/extension-api/testing");
  // `bash` is its own entry now, so the Executor's callable set is the entry's tool plus the core's own bundle.
  const bash = bashPackage.create({}, createFakeHostServices({ agentHome: "/h" })).agent!.durable;
  const off = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h" });
  const callable = [...(bash.tools ?? []), ...(off[0]!.tools ?? [])];
  const on = builtinExecutorExtensions({ workRoot: "/w", agentHome: "/h", codemode: true });
  const codemodeTool = (on[1]!.tools ?? [])[0]!;
  const toolJson = JSON.stringify({ name: codemodeTool.name, description: codemodeTool.description, parameters: codemodeTool.parameters });
  const section = (on[1]!.sections ?? [])[0]!;
  const text = String(await section.render({ agent: { callable } } as never, {} as never));
  const blocks = [...text.matchAll(/^### `([^`]+)`[\s\S]*?(?=^### |^$)/gm)].map((match) => ({ name: match[1]!, chars: match[0]!.length }));
  console.log(`\nthe codemode tool declaration: ${toolJson.length} chars (${codemodeTool.description.length} of them the description)`);
  console.log(`the codemode prompt section: ${text.length} chars, re-declaring ${blocks.length} tools:`);
  for (const block of blocks) console.log(`  ${block.name.padEnd(10)} ${block.chars} chars`);
  const total = toolJson.length + text.length;
  console.log(`total added to every request: ${total} chars, about ${Math.round(total / 4)} tokens`);
  console.log("(the tool description and the section carry the same tool schemas twice: once as JSON for the codemode call itself, once as TypeScript for scripts)");
  process.exit(0);
}

// The dry self-check's other half: the numbers the report prints must be the numbers the rows hold.
function accountingFailures(): string[] {
  const failures: string[] = [];
  const usage = { input: 100, cacheRead: 700, cacheWrite: 200 };
  if (promptOf(usage) !== 1000) failures.push(`promptOf gave ${promptOf(usage)}, expected 1000 (uncached + read + written)`);
  if (shareOf(usage) !== 0.7) failures.push(`shareOf gave ${shareOf(usage)}, expected 0.7`);
  if (shareOf({ input: 0, cacheRead: 0, cacheWrite: 0 }) !== null) failures.push("an empty prompt must report no share, not 0");
  const row: Row = { arm: "off", ticket: "synthetic", completed: true, verified: true, turns: 2, input: 100, output: 60, cacheRead: 700, cacheWrite: 200, prompt: promptOf(usage), cacheShare: shareOf(usage), wallMs: 1_000, cost: 0 };
  const total = sumOf([row, { ...row, input: 0, cacheRead: 300, cacheWrite: 0, prompt: 300, cacheShare: 1 }]);
  if (total.prompt !== 1_300) failures.push(`arm prompt ${total.prompt}, expected 1300`);
  if (total.input !== 100 || total.cacheRead !== 1_000 || total.cacheWrite !== 200) failures.push("arm components do not add up to its prompt");
  if (total.cacheShare !== 1_000 / 1_300) failures.push(`arm share ${total.cacheShare}, expected 10/13`);
  if (total.turns !== 4) failures.push(`arm turns ${total.turns}, expected 4`);
  const perTurn = Math.round(total.prompt / total.turns);
  if (perTurn !== 325) failures.push(`per-turn ${perTurn}, expected 325`);
  return failures;
}

if (args.values.dry) {
  // Self-check, no model: the scripted Executor's work must pass every verifier and the lazy one must fail all of them,
  // which is what makes "verified" a real score rather than a claim.
  const good = await runArmWith(dryExecutor);
  const bad = await runArmWith(() => lazyExecutor());
  const accounting = accountingFailures();
  console.log(`dry: scripted Executor ${good.verified}/${good.total} verified, lazy Executor ${bad.verified}/${bad.total} verified`);
  console.log(`dry: accounting ${accounting.length === 0 ? "ok" : `FAILED (${accounting.length})`}`);
  for (const failure of accounting) console.log(`  ${failure}`);
  process.exit(good.verified === good.total && bad.verified === 0 && accounting.length === 0 ? 0 : 1);
}

async function runArmWith(makeExec: (ticket: TicketSpec) => unknown): Promise<{ verified: number; total: number }> {
  const dir = mkdtempSync(join(tmpdir(), "pivot-codemode-dry-"));
  const workRoot = join(dir, "work");
  let verified = 0;
  try {
    for (const ticket of tickets) {
      const main = scripted((last) => {
        if (last.role === "toolResult") return say("ok");
        const trigger = parseTrigger(last.text);
        return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: ticket.brief }) : say("done");
      });
      const triggerId = `dry-${ticket.id}`;
      const ticketId = ticketIdOf(CONSOLE_SOURCE, triggerId, 0);
      mkdirSync(join(workRoot, ticketId), { recursive: true });
      ticket.seed?.(join(workRoot, ticketId));
      await withPivot({ main, exec: makeExec(ticket) as never, builtin: { workRoot, agentHome: join(dir, "home") }, env: workDirEnv, messengerless: true }, async ({ core }) => {
        await core.receive(consoleTrigger(triggerId, ticket.brief));
        await waitTerminal(core, ticketId, 60_000);
        if (ticket.verify(join(workRoot, ticketId))) verified += 1;
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { verified, total: tickets.length };
}

if (!args.values.yes) {
  console.log("nothing was called. Re-run with --yes to call the Executor model (it costs tokens), or --dry for the offline self-check.");
  process.exit(0);
}

const { loadPivotConfig } = await import("@pivot/host");
const { openPiModels } = await import("@pivot/host");
const { buildModels } = await import("@pivot/host");
const config = await loadPivotConfig();
const built = await buildModels(config, await openPiModels());
const model = built.models.getModel(config.models.executor.provider, config.models.executor.model);
if (!model) {
  console.error(`executor model ${config.models.executor.provider}/${config.models.executor.model} is not defined`);
  process.exit(1);
}
console.log(`model: ${model.provider}/${model.id}, thinking ${config.models.thinkingLevel ?? "medium"}, turn cap ${args.values.turns ?? 30}`);

const budget = Number(args.values.budget ?? 3);
const turnCap = Number(args.values.turns ?? 30);
const usage = fresh();
const rows: Row[] = [];
for (const arm of ["off", "on"] as const) {
  const dir = mkdtempSync(join(tmpdir(), `pivot-codemode-ab-${arm}-`));
  const workRoot = join(dir, "work");
  try {
    for (const ticket of tickets) {
      const before = { ...usage };
      const exec = realExecutor(model, built.models, usage, turnCap);
      const main = scripted((last) => {
        if (last.role === "toolResult") return say("ok");
        const trigger = parseTrigger(last.text);
        return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: ticket.brief }) : say("done");
      });
      const triggerId = `${arm}-${ticket.id}`;
      const ticketId = ticketIdOf(CONSOLE_SOURCE, triggerId, 0);
      mkdirSync(join(workRoot, ticketId), { recursive: true });
      ticket.seed?.(join(workRoot, ticketId));
      const startedAt = Date.now();
      let stage: string | undefined;
      await withPivot({ main, exec, builtin: { workRoot, agentHome: join(dir, "home"), ...(arm === "on" ? { codemode: true, codemodeInlineBudget: 0 } : {}), maxTurns: turnCap }, env: workDirEnv, messengerless: true }, async ({ core }) => {
        await core.receive(consoleTrigger(triggerId, ticket.brief));
        stage = await waitTerminal(core, ticketId, 15 * 60_000);
      });
      const verified = ticket.verify(join(workRoot, ticketId));
      const turns = usage.calls - before.calls;
      const input = usage.input - before.input;
      const cacheRead = usage.cacheRead - before.cacheRead;
      const cacheWrite = usage.cacheWrite - before.cacheWrite;
      const row: Row = {
        arm,
        ticket: ticket.id,
        completed: stage === "completed",
        verified,
        turns,
        input,
        output: usage.output - before.output,
        cacheRead,
        cacheWrite,
        prompt: promptOf({ input, cacheRead, cacheWrite }),
        cacheShare: shareOf({ input, cacheRead, cacheWrite }),
        wallMs: Date.now() - startedAt,
        cost: usage.cost - before.cost,
      };
      rows.push(row);
      console.log(
        `  ${arm.padEnd(3)} ${row.ticket.padEnd(8)} ${(row.completed ? "completed" : (stage ?? "timeout")).padEnd(9)} ${row.verified ? "verified" : "NOT verified"}  turns ${String(row.turns).padEnd(3)} prompt ${String(row.prompt).padEnd(7)} (uncached ${row.input}, cache write ${row.cacheWrite}, cache read ${row.cacheRead}, share ${pct(row.cacheShare)})  out ${row.output}  ${ms(row.wallMs)}  ${usd(row.cost)}`,
      );
      if (usage.cost > budget) {
        console.log(`  budget ${usd(budget)} reached; stopping the run`);
        break;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sums = (arm: "off" | "on") => sumOf(rows.filter((row) => row.arm === arm));
function sumOf(of: readonly Row[]) {
  const share = of.reduce((sum, row) => sum + row.cacheRead, 0) / Math.max(1, of.reduce((sum, row) => sum + row.prompt, 0));
  return {
    tickets: of.length,
    verified: of.filter((row) => row.verified).length,
    completed: of.filter((row) => row.completed).length,
    turns: of.reduce((sum, row) => sum + row.turns, 0),
    input: of.reduce((sum, row) => sum + row.input, 0),
    output: of.reduce((sum, row) => sum + row.output, 0),
    cacheRead: of.reduce((sum, row) => sum + row.cacheRead, 0),
    cacheWrite: of.reduce((sum, row) => sum + row.cacheWrite, 0),
    prompt: of.reduce((sum, row) => sum + row.prompt, 0),
    cacheShare: Number.isFinite(share) ? share : null,
    wallMs: of.reduce((sum, row) => sum + row.wallMs, 0),
    cost: of.reduce((sum, row) => sum + row.cost, 0),
  };
}
const off = sums("off");
const on = sums("on");
const delta = (a: number, b: number): string => (b === 0 ? "-" : `${(((a - b) / b) * 100).toFixed(0)}%`);
console.log("\narm  verified  completed  turns  prompt     uncached  cache-w  cache-r  share  out    wall     cost");
for (const [name, s] of [
  ["off", off],
  ["on", on],
] as const) {
  console.log(
    `${name.padEnd(4)} ${`${s.verified}/${s.tickets}`.padEnd(9)} ${String(s.completed).padEnd(10)} ${String(s.turns).padEnd(6)} ${String(s.prompt).padEnd(10)} ${String(s.input).padEnd(9)} ${String(s.cacheWrite).padEnd(8)} ${String(s.cacheRead).padEnd(8)} ${pct(s.cacheShare).padEnd(6)} ${String(s.output).padEnd(6)} ${ms(s.wallMs).padEnd(8)} ${usd(s.cost)}`,
  );
}
console.log(
  `\nchange with codemode on: verified ${off.verified} -> ${on.verified}, turns ${off.turns} -> ${on.turns} (${delta(on.turns, off.turns)}), prompt ${off.prompt} -> ${on.prompt} (${delta(on.prompt, off.prompt)}), output ${off.output} -> ${on.output} (${delta(on.output, off.output)}), wall ${ms(off.wallMs)} -> ${ms(on.wallMs)} (${delta(on.wallMs, off.wallMs)}), cost ${usd(off.cost)} -> ${usd(on.cost)}`,
);
console.log(`per turn: prompt ${Math.round(off.prompt / Math.max(1, off.turns))} -> ${Math.round(on.prompt / Math.max(1, on.turns))}; turns per Ticket ${(off.turns / Math.max(1, off.tickets)).toFixed(1)} -> ${(on.turns / Math.max(1, on.tickets)).toFixed(1)}`);

if (args.values.out) {
  mkdirSync(args.values.out, { recursive: true });
  const path = join(args.values.out, `codemode-ab-${setName}.json`);
  writeFileSync(path, `${JSON.stringify({ model: `${model.provider}/${model.id}`, turnCap, tickets: tickets.map((t) => t.id), rows, off, on }, null, 2)}\n`);
  console.log(`wrote ${path}`);
}
