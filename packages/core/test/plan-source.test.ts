import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PlanCriterionInput, PlanInput } from "../src/api.ts";
import { CoreError } from "../src/errors.ts";
import { validatePlan } from "../src/plan.ts";
import { say, scripted, SOURCE, withPivot } from "./kit.ts";

const PLAN: PlanInput = {
  goal: "Write the note",
  deliverables: [{ path: "note.txt", kind: "file" }],
  criteria: [{ id: "C1", statement: "The note exists", kind: "artifact", check: { path: "note.txt" } }],
  stop: "The note exists",
};

const withSource = (source: unknown): PlanInput => ({
  ...PLAN,
  criteria: [{ ...PLAN.criteria[0], source } as PlanCriterionInput],
});

const invalidSource = (source: unknown): void => {
  assert.throws(() => validatePlan(withSource(source)), (error: unknown) => error instanceof CoreError && error.code === "invalid_input");
};

test("plan attribution preserves the complete request quotation and distinguishes added requirements", () => {
  const quote = "  First write exactly two notes, then review both; do not publish except after approval.\nKeep the final newline.\n";
  const request = { kind: "request" as const, quote };
  const context = { kind: "context" as const, ref: "docs/notes.md:12", reason: "The existing reader requires UTF-8 notes" };
  const plan = validatePlan({
    ...PLAN,
    criteria: [
      { ...PLAN.criteria[0]!, source: request },
      { ...PLAN.criteria[0]!, id: "C2", source: context },
    ],
  });
  assert.deepEqual(plan.criteria.map((criterion) => criterion.source), [request, context]);
  request.quote = "changed outside the plan";
  context.reason = "changed outside the plan";
  assert.deepEqual(plan.criteria[0]?.source, { kind: "request", quote });
  assert.deepEqual(plan.criteria[1]?.source, { kind: "context", ref: "docs/notes.md:12", reason: "The existing reader requires UTF-8 notes" });
});

test("plans from legacy callers remain valid without attribution", () => {
  assert.equal(Object.hasOwn(validatePlan(PLAN).criteria[0]!, "source"), false);
});

test("plan validation refuses malformed supplied attribution", () => {
  for (const source of [
    null, false, 1, "request", [], {},
    { kind: "other", quote: "Write a note" },
    { kind: "request" },
    { kind: "request", quote: " \n\t" },
    { kind: "request", quote: 1 },
    { kind: "request", quote: "Write a note", ref: "docs/notes.md" },
    { kind: "context", reason: "Required by the reader" },
    { kind: "context", ref: "docs/notes.md" },
    { kind: "context", ref: " ", reason: "Required by the reader" },
    { kind: "context", ref: "docs/notes.md", reason: "\n" },
    { kind: "context", ref: 1, reason: "Required by the reader" },
    { kind: "context", ref: "docs/notes.md", reason: false },
    { kind: "context", ref: "docs/notes.md", reason: "Required by the reader", quote: "Write a note" },
  ]) invalidSource(source);
});

test("core APIs retain attribution and treat an attribution change as a new plan revision", { timeout: 30_000 }, async () => {
  await withPivot({
    main: scripted(() => say("done")),
    exec: scripted(() => say("done")),
    builtin: {
      workRoot: mkdtempSync(join(tmpdir(), "pivot-source-work-")),
      agentHome: mkdtempSync(join(tmpdir(), "pivot-source-home-")),
    },
  }, async ({ core, messenger, probe }) => {
    const quote = "  Write the note, but never publish it.\n";
    const source = { kind: "request" as const, quote };
    const original = withSource(source);
    const trigger = await messenger.emit({ text: quote });
    await probe.mainIdle();
    const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: trigger.triggerId, brief: PLAN.goal, plan: original });
    source.quote = "caller changed it";
    const ticket = await core.read({ kind: "ticket", ticketId });
    assert.deepEqual(ticket?.plan?.criteria[0]?.source, { kind: "request", quote });
    const returnedSource = ticket?.plan?.criteria[0]?.source;
    if (returnedSource !== undefined) Object.assign(returnedSource, { quote: "reader changed it" });
    assert.deepEqual((await core.read({ kind: "ticket", ticketId }))?.plan?.criteria[0]?.source, { kind: "request", quote });
    assert.deepEqual(await core.plan({ ticketId, plan: withSource({ kind: "request", quote }) }), { rev: 1, state: "pending" });
    const added = withSource({ kind: "context", ref: "docs/notes.md:12", reason: "The reader requires a note" });
    assert.deepEqual(await core.plan({ ticketId, plan: added }), { rev: 2, state: "pending" });
    assert.deepEqual(await core.plan({ ticketId, plan: added }), { rev: 2, state: "pending" });
    const listed = await core.read({ kind: "plans" });
    assert.deepEqual(JSON.parse(JSON.stringify(listed))[0].criteria[0].source, added.criteria[0]?.source);
    const listedSource = listed[0]?.criteria[0]?.source;
    if (listedSource !== undefined) Object.assign(listedSource, { reason: "reader changed it" });
    assert.deepEqual((await core.read({ kind: "plans" }))[0]?.criteria[0]?.source, added.criteria[0]?.source);
    await assert.rejects(core.plan({ ticketId, plan: withSource({ kind: "context", ref: "docs/notes.md", reason: " " }) }), (error: unknown) => error instanceof CoreError && error.code === "invalid_input");
    assert.equal((await core.read({ kind: "ticket", ticketId }))?.plan?.rev, 2);
  });
});
