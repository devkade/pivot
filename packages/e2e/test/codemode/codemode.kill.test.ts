// SIGKILL layer for codemode (`.scratch/codemode/issues/01` acceptance 2 and 5): the Executor runs a script whose second
// of three nested calls kills the host. A clean recover finishes the Ticket, a second recover changes nothing, and the
// run reports what the replay repeated and how many rows codemode added.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resultPath } from "../recovery/events.ts";
import { expectExit, REPEATS, runChild } from "../recovery/harness.ts";
import { RESULT_TEXT } from "./shared.ts";
import { soakOnly } from "../kill-set.ts";

const CHILD = new URL("./child.ts", import.meta.url).pathname;

interface Result {
  readonly stage: string | null;
  readonly outcomeText: string | null;
  readonly evidence?: string;
  readonly pendingReceipts: readonly string[];
  readonly sealed: boolean;
  readonly calls: readonly string[];
  readonly main: { readonly triggers: number; readonly created: number; readonly reports: number; readonly results: readonly string[] };
  readonly storage: {
    readonly kinds: Record<string, { readonly rows: number; readonly bytes: number }>;
    readonly documents: { readonly rows: number; readonly bytes: number };
    readonly revisions: { readonly rows: number; readonly bytes: number };
    readonly databaseBytes: number;
  };
}

describe("codemode: a script killed after two of three nested calls", { concurrency: 1, skip: soakOnly("CM1") }, () => {
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
    it(`repeat ${repeat}`, { timeout: 600_000 }, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), "pivot-codemode-kill-"));
      try {
        const killed = await runChild({ dir, child: CHILD, phase: "run", scenario: "codemode" });
        assert.equal(killed.signal, "SIGKILL", `the script's second call killed the host (code=${killed.code}, signal=${killed.signal})`);
        assert.equal(killed.code, null, "no graceful exit: the process died mid-script");

        const recovered = await runChild({ dir, child: CHILD, phase: "recover", scenario: "codemode", tag: "recover" });
        expectExit(recovered);
        const first = readFileSync(resultPath(dir), "utf8");
        const second = await runChild({ dir, child: CHILD, phase: "recover", scenario: "codemode", tag: "recover2" });
        expectExit(second);
        assert.equal(readFileSync(resultPath(dir), "utf8"), first, "a second recover changed the core's reads");

        const result = JSON.parse(first) as Result & { readonly evidence: string };
        // Every outward guarantee holds across the crash: one Trigger, one Ticket, one Report, one answer, sealed.
        assert.equal(result.stage, "completed");
        assert.equal(result.sealed, true, "the Executor conversation is sealed");
        assert.deepEqual(result.pendingReceipts, []);
        assert.equal(result.main.triggers, 1);
        assert.equal(result.main.created, 1);
        assert.equal(result.main.reports, 1);
        assert.equal(result.main.results.length, 1);
        // The finding: the script does not run to its end after a kill. Its interrupted nested call comes back as an
        // error, the script stops there, and the model is told exactly what ran.
        assert.equal(result.outcomeText, "the script was interrupted");
        assert.match(result.evidence, /may have partially run/);
        assert.match(result.evidence, /bash \(ok\), bash \(error\)/);
        // The first two calls ran once each and did not repeat; the third never ran, because the script threw at the second.
        assert.deepEqual(result.calls, ["1", "2"], `nested calls after Recovery: ${JSON.stringify(result.calls)}`);

        // Acceptance 5: the same three calls through codemode and directly, so the difference is codemode's.
        const plainDir = mkdtempSync(join(tmpdir(), "pivot-codemode-plain-"));
        try {
          const plain = await runChild({ dir: plainDir, child: CHILD, phase: "run", scenario: "codemode-off" });
          expectExit(plain);
          const plainResult = JSON.parse(readFileSync(resultPath(plainDir), "utf8")) as Result;
          assert.deepEqual(plainResult.storage.kinds, {}, "with the switch off there is no codemode document");
          t.diagnostic(
            `codemode off: ${plainResult.storage.documents.rows} documents (${plainResult.storage.documents.bytes} bytes), ${plainResult.storage.revisions.rows} revisions (${plainResult.storage.revisions.bytes} bytes), ${plainResult.storage.databaseBytes} bytes on disk`,
          );
        } finally {
          rmSync(plainDir, { recursive: true, force: true });
        }
        const codemodeRows = Object.values(result.storage.kinds).reduce((sum, kind) => sum + kind.rows, 0);
        const codemodeBytes = Object.values(result.storage.kinds).reduce((sum, kind) => sum + kind.bytes, 0);
        t.diagnostic(
          `codemode on (after a kill and a recover): ${codemodeRows} codemode documents (${codemodeBytes} bytes); the whole database ${result.storage.documents.rows} documents (${result.storage.documents.bytes} bytes), ${result.storage.revisions.rows} revisions (${result.storage.revisions.bytes} bytes), ${result.storage.databaseBytes} bytes on disk; kinds ${JSON.stringify(result.storage.kinds)}`,
        );
        assert.ok(codemodeRows >= 3, "the run, the journal and the store are stored");
        assert.ok(codemodeBytes < 100_000, `one script's codemode rows stay small: ${codemodeBytes}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`${message}\n(kept ${dir}: child logs, events.jsonl, pivot.sqlite)`, { cause: error });
      }
      rmSync(dir, { recursive: true, force: true });
    });
  }
});
