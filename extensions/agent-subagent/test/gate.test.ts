import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { obj, oneOf, str } from "@earendil-works/pi-schema";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createFakeHostServices } from "@pivot/extension-api/testing";
import { EMPTY_LEDGER, findingsLine, ledgerPath, readLedger, recordVerdict, type ReviewLedgerValue } from "../src/ledger.ts";
import { refusalText } from "../src/gate.ts";
import { missingFindings } from "../src/verdict.ts";
import { pivotExtension } from "../src/index.ts";

const EMPTY: ReviewLedgerValue = { rounds: 0, lastVerdict: null, findings: [], reviewed: false, children: [] };
const FAILED_ONCE: ReviewLedgerValue = {
  rounds: 1,
  lastVerdict: "fail",
  findings: [{ file: "src/a.ts", line: 12, claim: "the count excludes the header", evidence: "`wc -l count.txt` printed 2" }],
  reviewed: true,
  children: [],
};
const PASSED: ReviewLedgerValue = { rounds: 1, lastVerdict: "pass", findings: [], reviewed: true, children: [] };
const EXHAUSTED: ReviewLedgerValue = { ...FAILED_ONCE, rounds: 3 };

test("a claim with no review is refused, and the refusal says what to call", () => {
  const text = refusalText("ready", EMPTY, 3, true);
  assert.ok(text !== undefined);
  assert.match(text, /no review has judged this work yet/);
  assert.match(text, /delegate with the reviewer role/);
});

test("a claim after a passing verdict goes through", () => {
  assert.equal(refusalText("ready", PASSED, 3, true), undefined);
});

test("a claim after a failing verdict is refused, and shows the findings", () => {
  const text = refusalText("ready", FAILED_ONCE, 3, true);
  assert.ok(text !== undefined);
  assert.match(text, /2 round\(s\) left/);
  assert.match(text, /the count excludes the header/);
  assert.match(text, /wc -l count.txt/, "the evidence is shown, not just the claim");
});

test("at the round limit the refusal demands a person, not another attempt", () => {
  const text = refusalText("ready", EXHAUSTED, 3, true);
  assert.ok(text !== undefined);
  assert.match(text, /failed 3 times, which is the limit/);
  assert.match(text, /Report blocked instead/);
});

test("blocked is gated too, so a session cannot escape the gate by giving up at the first turn", () => {
  const text = refusalText("blocked", FAILED_ONCE, 3, true);
  assert.ok(text !== undefined, "blocked after a fail must not slip past the gate");
  assert.match(text, /refused/);
  // Before any review, blocked is a legitimate state and passes.
  assert.equal(refusalText("blocked", EMPTY, 3, true), undefined);
});

test("progress, idle and dropped never wait on a review", () => {
  for (const state of ["progress", "idle", "dropped"]) {
    assert.equal(refusalText(state, EMPTY, 3, true), undefined, `${state} is not a claim`);
    assert.equal(refusalText(state, EXHAUSTED, 3, true), undefined, `${state} on an exhausted ledger`);
  }
});

test("with no reviewer role configured the gate is inert, so an installation without one is unchanged", () => {
  assert.equal(refusalText("ready", EMPTY, 3, false), undefined);
  assert.equal(refusalText("ready", EXHAUSTED, 3, false), undefined);
});

test("a fail verdict with no finding is refused: a verdict nobody can act on is not a verdict", () => {
  assert.equal(missingFindings({ verdict: "fail" }), true);
  assert.equal(missingFindings({ verdict: "fail", findings: [] }), true);
  assert.equal(missingFindings({ verdict: "fail", findings: [{ claim: "x", evidence: "y" }] }), false);
  assert.equal(missingFindings({ verdict: "pass" }), false, "a pass needs no finding");
});

test("findingsLine names each finding with its location and evidence, and says so when there are none", () => {
  assert.equal(
    findingsLine([{ file: "a.ts", line: 3, claim: "wrong", evidence: "test failed" }]),
    "1. wrong (a.ts:3) — test failed",
  );
  assert.equal(findingsLine([{ claim: "whole ticket", evidence: "the suite fails" }]), "1. whole ticket — the suite fails");
  assert.match(findingsLine([]), /failed without naming a finding/);
});

// The claim that matters, through a real Harness. The `report` here is a **stand-in** that shares the core tool's name and
// returns a fixed line: this proves the wrap intercepts by name and that an off entry lets the call through unchanged. It
// does not prove anything about the core's own `report`, which this extension never sees (B10) and which the e2e layer is
// where to exercise.
async function reportThroughGate(gate: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-gate-"));
  const ctx = BACKGROUND_CONTEXT;
  const models = createModels();
  const faux = fauxProvider({});
  models.setProvider(faux.provider);
  const seen: string[] = [];
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("report", { state: "ready", text: "claimed" })], { stopReason: "toolUse" }),
    (context) => {
      for (const message of context.messages) {
        if (message.role !== "toolResult") continue;
        for (const part of message.content) if (part.type === "text") seen.push(part.text);
      }
      return fauxAssistantMessage([fauxText("ok")]);
    },
  ]);
  await writeFile(join(dir, "reviewer.md"), "---\nname: reviewer\ndescription: Judges.\ntools: [read, verdict]\nmaxTurns: 5\n---\nJudge.\n");
  const apis = pivotExtension.create({ subagentsDir: dir, gate, rounds: 3 }, createFakeHostServices({ entryId: "subagent", agentDir: dir }));
  const extension = apis.agent!.durable;
  const report = defineTool({
    name: "report",
    description: "the core's report",
    parameters: obj({ state: oneOf(["ready", "blocked", "progress"] as const), text: str() }),
    async execute(args) {
      return { output: [{ type: "text", text: `accepted ${args.state}` }] };
    },
  });
  const coreExecutor = defineExtension({ name: "pivot.core.executor", tools: [report] });
  const registry = createRegistry();
  registry.install(coreExecutor);
  registry.install(extension);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [coreExecutor, extension], cwd: dir } });
    harness.resume();
    await (await root.submit({ type: "input", content: "go" }, ctx)).wait(ctx);
    return seen.join("\n");
  } finally {
    await harness.close(ctx);
  }
}

test("with the gate on, a ready that no review judged is refused and names the reviewer", async () => {
  const text = await reportThroughGate(true);
  assert.match(text, /report ready refused: no review has judged this work yet/);
  assert.match(text, /delegate with the reviewer role/);
});

test("with the gate off, the core's report answers exactly as before", async () => {
  const text = await reportThroughGate(false);
  assert.equal(text, "accepted ready", "an off entry must not change what report returns");
});

test("the ledger is a file in the Ticket's work directory, and a first read is empty", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-ledger-"));
  assert.equal(ledgerPath(dir), join(dir, ".pivot", "review.json"));
  assert.deepEqual(await readLedger(dir), EMPTY_LEDGER);
});

test("recording a verdict writes it, counts the round, and reads back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-ledger-w-"));
  const recorded = await recordVerdict(dir, "fail", [{ file: "a.ts", claim: "wrong", evidence: "test failed" }]);
  assert.equal(recorded.rounds, 1);
  assert.equal(recorded.lastVerdict, "fail");
  assert.equal(recorded.reviewed, true);
  // Asserted against literals, not against `recorded`: comparing the writer's own return value with its own reader would
  // pass even if both were wrong the same way.
  const read = await readLedger(dir);
  assert.deepEqual(read, {
    rounds: 1,
    lastVerdict: "fail",
    findings: [{ file: "a.ts", claim: "wrong", evidence: "test failed" }],
    reviewed: true,
    children: [],
  });
  // Only a fail spends the budget. A pass is the outcome the budget exists to reach, so counting it would make a session
  // that fixed three real problems fail on its fourth.
  const passed = await recordVerdict(dir, "pass", []);
  assert.equal(passed.rounds, 1, "a pass does not spend a round");
  assert.equal(passed.lastVerdict, "pass");
  const failedAgain = await recordVerdict(dir, "fail", [{ claim: "still wrong", evidence: "npm test exited 1" }]);
  assert.equal(failedAgain.rounds, 2, "a second fail does");
});

test("a corrupt or half-written ledger reads as empty, so a claim is refused rather than granted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-ledger-bad-"));
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(join(dir, ".pivot"), { recursive: true });
  await writeFile(join(dir, ".pivot", "review.json"), '{"rounds": 1, "lastVerdict": "pa');
  assert.deepEqual(await readLedger(dir), EMPTY_LEDGER);
  // And a ledger claiming a pass it cannot back is not a pass either.
  await writeFile(join(dir, ".pivot", "review.json"), '{"rounds": "many", "lastVerdict": "maybe", "reviewed": "yes"}');
  assert.deepEqual(await readLedger(dir), EMPTY_LEDGER);
});
