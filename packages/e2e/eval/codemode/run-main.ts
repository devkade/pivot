#!/usr/bin/env node
// The Main Session A/B (`.scratch/codemode/issues/02`, acceptance 2): after six finished Tickets, one question that needs
// every Ticket's result. Main has no work tools and no shell, so without codemode it must call `read_ticket` once per
// Ticket; with codemode one script can loop over the same tool.
//
//   node packages/e2e/eval/codemode/run-main.ts --dry
//   node packages/e2e/eval/codemode/run-main.ts --yes [--n 6] [--budget 3] [--out <dir>]
//
// The fixtures are built by a scripted Main and a scripted Executor, so only the measured question reaches the real model.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { AssistantMessage, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { call, CONSOLE_SOURCE, consoleTrigger, observedTelemetry, say, scripted, withPivot, workDirEnv, type Scripted } from "../../../core/test/kit.ts";
import { ticketIdOf } from "../../../core/src/ids.ts";

const usd = (x: number): string => (x === 0 ? "$0" : `$${x.toFixed(3)}`);
// Same accounting as the Executor A/B: a request's prompt is uncached + cache-read + cache-write. Kept as functions so
// --dry tests the arithmetic without a model.
const promptOf = (u: { readonly input: number; readonly cacheRead: number; readonly cacheWrite: number }): number => u.input + u.cacheRead + u.cacheWrite;
const shareOf = (u: { readonly input: number; readonly cacheRead: number; readonly cacheWrite: number }): number | null => {
  const prompt = promptOf(u);
  return prompt === 0 ? null : u.cacheRead / prompt;
};
// The dry self-check's other half: the numbers printed for an arm must be the numbers its usage holds.
function accountingFailures(): string[] {
  const failures: string[] = [];
  const usage = { input: 100, cacheRead: 700, cacheWrite: 200 };
  if (promptOf(usage) !== 1_000) failures.push(`promptOf gave ${promptOf(usage)}, expected 1000`);
  if (shareOf(usage) !== 0.7) failures.push(`shareOf gave ${shareOf(usage)}, expected 0.7`);
  if (shareOf({ input: 0, cacheRead: 0, cacheWrite: 0 }) !== null) failures.push("an empty prompt must report no share, not 0");
  return failures;
}
const ms = (x: number): string => `${(x / 1000).toFixed(1)}s`;

interface Usage {
  calls: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  wallMs: number;
  toolCalls: string[];
}

const fresh = (): Usage => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, wallMs: 0, toolCalls: [] });

const args = parseArgs({
  options: {
    dry: { type: "boolean" },
    yes: { type: "boolean" },
    n: { type: "string" },
    budget: { type: "string" },
    out: { type: "string" },
  },
});

const COUNT = Math.max(1, Math.min(20, Number(args.values.n ?? 6)));
const FIXTURES = Array.from({ length: COUNT }, (_, index) => `fixture-${index + 1}`);
const RESULT = (index: number): string => `result-${index + 1}`;
const STARTED = (index: number): number => 1_700_000_000_000 + index;
// The relay into Main's conversation carries each report's text, evidence and status, so those are not a question. `startedAt`
// is in the Ticket's own record and nowhere in the relay, so answering means reading every Ticket: the tool-only loop.
const QUESTION =
  `MEASURE: one line per Ticket that finished — its id and its startedAt (the millisecond timestamp it started). There are ${COUNT} of them, do not skip any.`;

// The fixture phase: create each Ticket and let a scripted Executor finish it with a known result.
function fixtureMain(): Scripted {
  return scripted((last) => {
    if (last.role === "toolResult") return say("ok");
    const trigger = /^\[trigger (\S+)\]/.exec(last.text);
    if (trigger !== null) return call("create_ticket", { triggerRef: trigger[1]!, brief: `fixture work (${trigger[1]})` });
    return say("ok");
  });
}

function fixtureExec(): Scripted {
  return scripted((last) => {
    if (last.role === "toolResult") return say("finished");
    const match = /fixture-(\d+)/.exec(last.text);
    const index = match === null ? 1 : Number(match[1]);
    return call("report", { state: "ready", text: RESULT(index - 1), evidence: "checked" });
  });
}

async function measure(arm: "off" | "on", driver: (context: TranscriptContext, options?: SimpleStreamOptions) => Promise<AssistantMessage>, usage: Usage) {
  const dir = mkdtempSync(join(tmpdir(), `pivot-main-ab-${arm}-`));
  const workRoot = join(dir, "work");
  try {
    let real = false;
    const calls: never[] = [];
    const main: Scripted = {
      calls,
      async whenCalls(): Promise<void> {},
      async factory(context, options) {
        const last = context.messages.findLast((message) => (message.role as string) !== "system");
        const text = typeof last?.content === "string" ? last.content : ((last?.content ?? []) as { type: string; text?: string }[]).flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("");
        if (text.includes("MEASURE")) real = true;
        if (!real) return fixtureMain().factory(context, options);
        usage.calls += 1;
        const started = Date.now();
        const message = await driver(context, options);
        for (const part of message.content) if (part.type === "toolCall") usage.toolCalls.push(part.name);
        usage.wallMs += Date.now() - started;
        usage.input += message.usage.input;
        usage.output += message.usage.output;
        usage.cacheRead += message.usage.cacheRead;
        usage.cacheWrite += message.usage.cacheWrite;
        usage.cost += message.usage.cost?.total ?? 0;
        return message;
      },
    };
    const telemetry = observedTelemetry();
    const result = await withPivot(
      {
        main,
        exec: fixtureExec(),
        builtin: { workRoot, agentHome: join(dir, "home") },
        env: workDirEnv,
        telemetry,
        messengerless: true,
        ...(arm === "on" ? { mainCodemode: true, mainCodemodeInlineBudget: 0 } : {}),
      },
      async ({ core, probe }) => {
        // Built without Main: an unaddressed Trigger and a direct createTicket, so the fixtures are in the store and not in
        // the conversation the measured question runs in.
        for (const [index, id] of FIXTURES.entries()) {
          await core.receive({ ...consoleTrigger(id, `fixture work (${id})`), addressed: false, receivedAt: STARTED(index) });
          await core.createTicket({ source: CONSOLE_SOURCE, triggerId: id, brief: `fixture work (${id})` });
        }
        // Every fixture Ticket must be finished before the question, or the question would read tickets that are still open.
        for (const id of FIXTURES) {
          const ticketId = ticketIdOf(CONSOLE_SOURCE, id, 0);
          const deadline = Date.now() + 60_000;
          for (;;) {
            const view = await core.read({ kind: "ticket", ticketId });
            if (view?.stage === "completed") break;
            if (Date.now() > deadline) throw new Error(`fixture ${id} did not complete`);
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        }
        const startedAt = Date.now();
        await core.receive(consoleTrigger("measure", QUESTION));
        const deadline = Date.now() + 5 * 60_000;
        let answer = "";
        for (;;) {
          await probe.mainIdle();
          const messages = await probe.mainMessages();
          answer = messages.filter((message) => message.role === "assistant").at(-1)?.text ?? "";
          if (FIXTURES.every((_, index) => answer.includes(String(STARTED(index)))) || Date.now() > deadline) break;
          if (Date.now() > deadline) break;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        return { answer, wallMs: Date.now() - startedAt };
      },
    );
    const complete = FIXTURES.every((_, index) => result.answer.includes(String(STARTED(index))));
    return { complete, answer: result.answer, turns: usage.calls, wallMs: result.wallMs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (args.values.dry) {
  // Without a model: an answer that names every result must score complete, one that names a single result must not.
  const scriptedPolicy = scripted((last) => {
    if (last.text.includes("MEASURE")) return say(FIXTURES.map((_, index) => String(STARTED(index))).join("\n"));
    if (last.role === "toolResult") return say("ok");
    const trigger = /^\[trigger (\S+)\]/.exec(last.text);
    return trigger === null ? say("ok") : call("create_ticket", { triggerRef: trigger[1]!, brief: "fixture" });
  });
  const lazyPolicy = scripted((last) => {
    if (last.text.includes("MEASURE")) return say(String(STARTED(0)));
    if (last.role === "toolResult") return say("ok");
    const trigger = /^\[trigger (\S+)\]/.exec(last.text);
    return trigger === null ? say("ok") : call("create_ticket", { triggerRef: trigger[1]!, brief: "fixture" });
  });
  const driverOf = (policy: Scripted) => (context: TranscriptContext, options?: SimpleStreamOptions) => policy.factory(context, options);
  const good = await measure("off", driverOf(scriptedPolicy), fresh());
  const bad = await measure("off", driverOf(lazyPolicy), fresh());
  const accounting = accountingFailures();
  console.log(`dry: an answer naming every result scores ${good.complete ? "complete" : "INCOMPLETE"}, one naming a single result scores ${bad.complete ? "COMPLETE (wrong)" : "incomplete"}`);
  console.log(`dry: accounting ${accounting.length === 0 ? "ok" : `FAILED (${accounting.length})`}`);
  for (const failure of accounting) console.log(`  ${failure}`);
  process.exit(good.complete && !bad.complete && accounting.length === 0 ? 0 : 1);
}

if (!args.values.yes) {
  console.log("nothing was called. Re-run with --yes to call the Main model, or --dry for the offline self-check.");
  process.exit(0);
}

const { loadPivotConfig, openPiModels, buildModels } = await import("@pivot/host");
const config = await loadPivotConfig();
const built = await buildModels(config, await openPiModels());
const model = built.models.getModel(config.models.main.provider, config.models.main.model);
if (!model) {
  console.error(`main model ${config.models.main.provider}/${config.models.main.model} is not defined`);
  process.exit(1);
}
console.log(`Main codemode A/B: ${COUNT} finished Tickets, one question. model ${model.provider}/${model.id}`);

const limit = Number(args.values.budget ?? 3);
const rows: { arm: "off" | "on"; usage: Usage; complete: boolean; wallMs: number; answer: string }[] = [];
for (const arm of ["off", "on"] as const) {
  const usage = fresh();
  const driver = async (context: TranscriptContext, options?: SimpleStreamOptions): Promise<AssistantMessage> =>
    built.models.completeSimple(model, context, { ...(options?.signal ? { signal: options.signal } : {}) });
  const result = await measure(arm, driver, usage);
  rows.push({ arm, usage, complete: result.complete, wallMs: result.wallMs, answer: result.answer });
  const prompt = promptOf(usage);
  console.log(
    `  ${arm.padEnd(3)} ${result.complete ? "complete  " : "INCOMPLETE"} turns ${String(usage.calls).padEnd(3)} prompt ${String(prompt).padEnd(7)} (uncached ${usage.input}, cache read ${usage.cacheRead})  out ${usage.output}  ${ms(result.wallMs)}  ${usd(usage.cost)}  tools ${usage.toolCalls.join(", ") || "(none)"}`,
  );
  if (usage.cost > limit) {
    console.log(`  budget ${usd(limit)} reached; stopping`);
    break;
  }
}
for (const row of rows) console.log(`\n--- ${row.arm} answer ---\n${row.answer.slice(0, 400)}`);
if (args.values.out) {
  mkdirSync(args.values.out, { recursive: true });
  const path = join(args.values.out, "codemode-main-ab.json");
  writeFileSync(
    path,
    `${JSON.stringify({ model: `${model.provider}/${model.id}`, fixtures: COUNT, rows: rows.map((row) => ({ arm: row.arm, complete: row.complete, wallMs: row.wallMs, ...row.usage })) }, null, 2)}\n`,
  );
  console.log(`\nwrote ${path}`);
}
