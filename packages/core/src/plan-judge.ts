// P2a: when an Assignment reports ready, the core judges the card's machine-checkable criteria and records each status
// on the effective card and in the plan ledger, stamped with the Assignment. Nothing here blocks completion yet (P2b);
// an owner criterion stays pending, and a judgement that cannot run (no working directory, no `gh`, a timeout) stays
// pending with its reason rather than reading as a failure the model did not cause.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";
import type { PlanCheck, PlanCriterionStatus } from "./api.ts";
import { CTX } from "./ctx.ts";
import { PlanLedgerDoc, TicketRecordDoc, TicketStateDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import type { TaskId } from "@earendil-works/pi-durable";

// A judged command is bounded: an acceptance check that hangs is not evidence, and the Reporter waits for this.
const COMMAND_LIMIT_MS = 10 * 60_000;
// Enough of a command's output to say what it printed; the status is the exit code, not this text.
const OUTPUT_MAX = 2_000;

export type Judged = { readonly status: PlanCriterionStatus; readonly detail?: string };

type Run = { readonly code: number; readonly output: string } | { readonly error: string };

function limitText(text: string): string {
  return text.length <= OUTPUT_MAX ? text : `${text.slice(0, OUTPUT_MAX)}…`;
}

// argv as given, no shell: the criterion is a command and its exit code, not a line a shell could reinterpret.
function runCommand(cmd: readonly string[], cwd: string, limitMs: number): Promise<Run> {
  const { promise, resolve } = Promise.withResolvers<Run>();
  const [program, ...args] = cmd;
  if (program === undefined) {
    resolve({ error: "an empty command" });
    return promise;
  }
  const child = spawn(program, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const timer = setTimeout(() => child.kill("SIGKILL"), limitMs);
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
  child.once("error", (error) => {
    clearTimeout(timer);
    resolve({ error: error.message });
  });
  child.once("close", (code, signal) => {
    clearTimeout(timer);
    if (signal !== null) resolve({ error: `killed by ${signal}` });
    else resolve({ code: code ?? 1, output: limitText(output) });
  });
  return promise;
}

function artifactPath(path: string, workingDir: string): string | undefined {
  if (isAbsolute(path)) return undefined;
  const normalized = normalize(path);
  if (normalized === ".." || normalized.startsWith(`..${sep}`)) return undefined;
  return `${workingDir}${sep}${normalized}`;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export async function judgeCheck(check: PlanCheck, workingDir: string | undefined, limitMs = COMMAND_LIMIT_MS): Promise<Judged> {
  if ("cmd" in check) {
    if (workingDir === undefined || workingDir === "") return { status: "pending", detail: "no working directory to run in" };
    const run = await runCommand(check.cmd, workingDir, limitMs);
    if ("error" in run) return { status: "pending", detail: run.error };
    const expected = check.expect ?? 0;
    if (run.code !== expected) return { status: "unmet", detail: `exit ${run.code}, expected ${expected}` };
    if (check.pattern !== undefined && !run.output.includes(check.pattern)) return { status: "unmet", detail: `output did not contain ${JSON.stringify(check.pattern)}` };
    return { status: "met" };
  }
  if ("evidence" in check) return { status: "pending", detail: "an owner criterion waits for a person" };
  if (check.pr !== undefined) {
    const run = await runCommand(["gh", "pr", "view", String(check.pr), "--json", "state", "--jq", ".state"], workingDir ?? process.cwd(), limitMs);
    if ("error" in run) return { status: "pending", detail: run.error };
    const state = run.output.trim();
    if (run.code !== 0) return { status: "unmet", detail: state === "" ? `gh exited ${run.code}` : state };
    return state === "OPEN" ? { status: "met" } : { status: "unmet", detail: `pull request ${check.pr} is ${state || "unknown"}` };
  }
  if (workingDir === undefined || workingDir === "" || check.path === undefined) return { status: "pending", detail: "no working directory to check in" };
  const path = artifactPath(check.path, workingDir);
  if (path === undefined) return { status: "unmet", detail: `${check.path} is outside the working directory` };
  try {
    const info = await stat(path);
    if (check.sha256 !== undefined) {
      if (!info.isFile()) return { status: "unmet", detail: `${check.path} is not a file` };
      const digest = sha256(await readFile(path));
      if (digest !== check.sha256) return { status: "unmet", detail: `${check.path} hashed ${digest}` };
    }
    return { status: "met" };
  } catch {
    return { status: "unmet", detail: `${check.path} is missing` };
  }
}

/**
 * Judges the effective card's machine-checkable criteria and records the statuses on the card and in the ledger, stamped
 * with the Assignment that reported. The call is a no-op when the Ticket has no card, or when a newer Assignment or a
 * newer card revision moved on while the commands ran.
 */
export async function judgePlan(rt: Runtime, ticketId: string): Promise<void> {
  const snapshot = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
  if (snapshot === undefined) return;
  // The revision this Assignment started with, not whatever card is in force when the ready Report arrives.
  const state = await rt.harness.snapshot(TicketStateDoc, snapshot.latestTaskId as TaskId, CTX);
  const plan = state?.planAtStart ?? snapshot.plan;
  if (plan === undefined) return;
  const machine = plan.criteria.filter((criterion) => criterion.kind !== "owner");
  if (machine.length === 0) return;
  const results: Record<string, PlanCriterionStatus> = {};
  for (const criterion of machine) results[criterion.id] = (await judgeCheck(criterion.check, snapshot.workingDir)).status;
  const assignment = snapshot.generations;
  const at = rt.now();
  await rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      if (record.generations !== assignment) return;
      // The verdict belongs to this Assignment and this revision, whatever the card says later.
      record.planJudgements = { ...record.planJudgements, [assignment]: { rev: plan.rev, at, results: { ...results } } };
      const current = record.plan;
      const ledger = await tx.doc(PlanLedgerDoc, ticketId, null);
      ledger.ticketId = ticketId;
      ledger.entries = [...ledger.entries, { rev: plan.rev, at, from: current?.state ?? "none", to: current?.state ?? "none", by: "auto", assignment, criteria: { ...results } }];
      // A revision a person or the mode approved while the Assignment ran owns the card now; its criteria are judged by
      // the next Assignment's ready Report, so no stale status is written onto it.
      if (current === undefined || current.rev !== plan.rev) return;
      record.plan = {
        ...current,
        criteria: current.criteria.map((criterion) => {
          const status = results[criterion.id];
          return status === undefined ? criterion : { ...criterion, status };
        }),
      };
    }, CTX),
  );
}
