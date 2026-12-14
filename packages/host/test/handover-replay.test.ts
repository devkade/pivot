// #695: replay a stalled handover in an isolated state directory. The supervisor's journal says which stage stalled and
// for how long; the host child's drain record says what was still pending when the drain was asked for.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { DRAIN_RECORD, drainWithRecord } from "../src/drain-record.ts";
import { handoverFiles } from "../src/supervisor-handover.ts";
import { openTelemetry } from "../src/telemetry.ts";

test("a stalled handover: the journal names the stage and the drain record names what held it", { timeout: 60_000 }, async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "pivot-handover-replay-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  for (const dir of ["packages", "extensions", "node_modules/.pnpm"]) await mkdir(join(repo, dir), { recursive: true });
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "node_modules/.pnpm/lock.yaml"]) await writeFile(join(repo, file), "{}");
  const files = await handoverFiles(repo, parent, "base", undefined);
  const gate = { target: "next", ok: true, output: "" };
  const telemetry = await openTelemetry(join(parent, "telemetry.sqlite"), 2);
  try {
    // The supervisor's side: it started the swap and drained the running generation.
    await files.record("preparing", 1, gate);
    await files.record("draining", 1, gate);
    // The host child's side: the drain was asked for with this much work pending, then the supervisor's wait ran out
    // and it sent `resume`, which cancelled the drain.
    const controller = new AbortController();
    await assert.rejects(
      drainWithRecord(
        telemetry.context,
        { drain: 1, generation: 2 },
        {
          pendingWork: async () => ({ tickets: 1, jobs: 0, compactions: 0, tasks: 3, calls: 2, writes: 1, sources: 1 }),
          drain: async () => {
            controller.abort();
            throw new Error("Drain cancelled");
          },
        },
        controller.signal,
      ),
    );
    // The supervisor's side again: the swap was cancelled because the drain did not finish in time.
    await files.record("cancelled", 1, gate, "drain failed or cancelled");
    await files.close();
  } finally {
    await telemetry.close();
  }

  const journal = (await readFile(join(parent, "handover-journal.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(
    journal.map((line) => line.stage),
    ["preparing", "draining", "cancelled"],
  );
  assert.equal(journal[0]?.swap, journal[2]?.swap, "the three stages belong to one swap");
  assert.equal(journal[2]?.failure, "drain failed or cancelled");
  const stalled = (journal[2]?.elapsedMs as number) - (journal[1]?.elapsedMs as number);
  assert.ok(stalled >= 0, "the wait between the drain stage and the cancel is the stall the journal measures");

  const db = new DatabaseSync(join(parent, "telemetry.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT attributes FROM telemetry_spans WHERE name = ?").get(DRAIN_RECORD) as { attributes: string } | undefined;
    const attributes = JSON.parse(row?.attributes ?? "{}") as Record<string, unknown>;
    assert.equal(attributes.outcome, "resumed", "the drain was cancelled by the supervisor's resume");
    assert.equal(attributes["pending.calls"], 2, "and the record says what was still pending when it was asked for");
    assert.equal(attributes["pending.tasks"], 3);
    assert.equal(typeof attributes["drain.ms"], "number");
  } finally {
    db.close();
  }
});
