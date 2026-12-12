// The host's side of a Ticket's done-when check: one shell command in the Ticket's own directory, with the narrow
// environment Pivot's shells get, and a deadline that kills the command's whole group.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { doneCheckRunner } from "../src/done-check.ts";

function workspace(): { root: string; workRoot: string; agentHome: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "pivot-done-check-"));
  const workRoot = join(root, "work");
  const agentHome = join(root, "home");
  // A Ticket's own directory exists before its check runs: its Executor has worked there. The fallback is the same
  // directory the built-in Executor starts a Ticket in.
  for (const name of ["t1", "t7"]) mkdirSync(join(workRoot, name), { recursive: true });
  mkdirSync(agentHome, { recursive: true });
  return {
    root,
    workRoot,
    agentHome,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("a passing check reports exit 0 and what it printed", { timeout: 20_000 }, async () => {
  const where = workspace();
  try {
    const runner = doneCheckRunner({ workRoot: where.workRoot, agentHome: where.agentHome });
    const result = await runner.run({ command: "echo the check ran", ticketId: "t1", dir: null });
    assert.deepEqual(result, { exitCode: 0, output: "the check ran\n", timedOut: false });
  } finally {
    where.cleanup();
  }
});

test("a failing check keeps its exit code and the end of its combined output", { timeout: 20_000 }, async () => {
  const where = workspace();
  try {
    const runner = doneCheckRunner({ workRoot: where.workRoot, agentHome: where.agentHome });
    const result = await runner.run({ command: "echo out; echo err >&2; exit 3", ticketId: "t1", dir: null });
    assert.equal(result.exitCode, 3);
    assert.equal(result.timedOut, false);
    assert.match(result.output, /out/);
    assert.match(result.output, /err/);
  } finally {
    where.cleanup();
  }
});

test("the check runs in the ticket's own directory, with HOME as the agent home and nothing of Pivot's", { timeout: 20_000 }, async () => {
  const where = workspace();
  try {
    const dir = join(where.root, "ticket-dir");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(where.workRoot, "t7"), { recursive: true });
    const runner = doneCheckRunner({ workRoot: where.workRoot, agentHome: where.agentHome });
    const inTicket = await runner.run({ command: "pwd; echo $HOME", ticketId: "t1", dir });
    const [pwd, home] = inTicket.output.trim().split("\n");
    // `pwd` reports the resolved path on this platform (/private/var/… for /var/…), so the comparison is by suffix.
    assert.ok(pwd?.endsWith(dir), `the command ran where the Ticket works: ${pwd}`);
    assert.equal(home, where.agentHome, "HOME is the agent's, not the host's");
    assert.equal(inTicket.exitCode, 0);

    // A period that recorded no directory of its own works in the Ticket's directory under the work root.
    const fallback = await runner.run({ command: "pwd", ticketId: "t7", dir: null });
    assert.ok(fallback.output.trim().endsWith(join(where.workRoot, "t7")), `the fallback is the Ticket's own directory: ${fallback.output}`);
  } finally {
    where.cleanup();
  }
});

test("a command still running at its deadline is killed with its group and reports 124", { timeout: 20_000 }, async () => {
  const where = workspace();
  try {
    const runner = doneCheckRunner({ workRoot: where.workRoot, agentHome: where.agentHome, timeoutSeconds: 0.3 });
    const started = Date.now();
    const result = await runner.run({ command: "sleep 30 & sleep 30; echo never", ticketId: "t1", dir: null });
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, 124);
    assert.ok(Date.now() - started < 10_000, "the deadline ended the command instead of waiting for it");
  } finally {
    where.cleanup();
  }
});

test("a directory that does not exist ends the check as an error instead of hanging", { timeout: 20_000 }, async () => {
  const where = workspace();
  try {
    const runner = doneCheckRunner({ workRoot: where.workRoot, agentHome: where.agentHome });
    const result = await runner.run({ command: "echo hi", ticketId: "t1", dir: join(where.root, "no-such-dir") });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.timedOut, false);
  } finally {
    where.cleanup();
  }
});
