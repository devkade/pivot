import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { budgetRefusal, reviewHistory, reviewTool } from "../src/review.ts";
import { reviewerInput } from "../src/review-input.ts";
import { reviewText } from "../src/review-text.ts";
import { refusalText } from "../src/gate.ts";
import { findingSchema } from "../src/finding.ts";
import { judgedSchema } from "../src/ledger.ts";
import { verdictTool } from "../src/verdict.ts";
import { personRequests } from "../src/requests.ts";
import { DELEGATION_TEXT, REVIEWER_TEXT } from "../src/index.ts";

const D = "a".repeat(64);
const witness = { command: "cat hello.txt", output: "bye" };

function whatTheModelsRead(): string {
  const review = reviewTool({ reviewer: () => ({ name: "r", description: "d", tools: [], maxTurns: null, path: "p" }), removeExtensions: [], rounds: 3 });
  const verdict = verdictTool();
  const ledger = { criteria: [], open: [{ id: "D1", finding: { claim: "C", evidence: "E", ...witness } }], raised: 1 };
  const failed = { verdict: "fail" as const, findings: [{ claim: "A", evidence: "x", ...witness }, { claim: "NOTE (non-blocking): B", evidence: "y", ...witness }], criteria: [{ id: "c1", result: "missed" as const, statement: "S", evidence: "e" }] };
  const passed = { verdict: "pass" as const, findings: [{ claim: "N", evidence: "n" }], criteria: [{ id: "c1", result: "missed" as const, statement: "S", evidence: "e" }] };
  const frozen = [{ id: "c1", statement: "S" }];
  const open = [{ id: "D1", finding: { claim: "C", evidence: "E", ...witness }, rebuttal: "R" }];
  const history = reviewHistory([
    { toolName: "review", isError: false, text: reviewText(failed, D) },
    { toolName: "review", isError: false, text: reviewText(passed, D) },
  ]);
  return JSON.stringify({
    reviewDescription: review.description,
    reviewParameters: review.parameters,
    verdictDescription: verdict.description,
    verdictParameters: verdict.parameters,
    finding: findingSchema,
    judged: judgedSchema,
    reviewerPrompt: REVIEWER_TEXT,
    delegationPrompt: DELEGATION_TEXT,
    failedText: reviewText(failed, D, ledger),
    passedText: reviewText(passed, D),
    input: reviewerInput(["brief", "[job 1 finished] x"], "/w", { frozen, open, change: "CH" }),
    requests: personRequests(["[job 1 finished] x", "a"]),
    history,
    refusals: [
      refusalText("ready", history, D, 3),
      refusalText("ready", history, "b".repeat(64), 3),
      refusalText("ready", history, "b".repeat(64), 2),
      refusalText("ready", reviewHistory([]), undefined, 3),
      budgetRefusal(3, 3),
      budgetRefusal(2, 3),
    ],
  });
}

test("with the bundle 1 option off, every text a model reads and every refusal is byte for byte what the bench had before it", () => {
  assert.equal(createHash("sha256").update(whatTheModelsRead()).digest("hex"), "57647230a933553368f403f97a7fe9866ce1fd2bf8192f9603568942d26e24b3");
});
