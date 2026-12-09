// P2a: a ready Report durably requests a judgement of the card revision its Assignment started with. The request and
// its verdict live on the Ticket record, keyed by the Assignment, so a restart can find a request nobody ran; a process
// that dies after claiming one leaves it `interrupted` rather than running side-effecting commands twice. A check that
// cannot run (no working directory, no `gh`, a timeout, an unreadable path) stays pending with its reason, never a pass.

import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, normalize, sep } from "node:path";
import type { PlanCheck, PlanCriterionResult, PlanCriterionStatus, PlanJudgement } from "./api.ts";
import { CTX } from "./ctx.ts";
import { PlanLedgerDoc, TicketRecordDoc } from "./docs.ts";
import type { Runtime } from "./runtime-context.ts";
import type { TicketRecord } from "./ticket-lookup.ts";
import { inputOf } from "./ticket-lookup.ts";

// A judged command is bounded: an acceptance check that hangs is not evidence, and the Reporter waits for this.
const COMMAND_LIMIT_MS = 10 * 60_000;
// What a person reads of a command's output; matching never reads this, the stream does (a verbose build's marker may
// print after the preview is full).
const OUTPUT_PREVIEW_MAX = 2_000;
// A hard cap on what one command may hold in memory; the preview keeps the first part and matching stops at the cap.
const OUTPUT_BUFFER_MAX = 1_000_000;

export type Judged = PlanCriterionResult;

type Run = { readonly code: number; readonly output: string; readonly patternHit: boolean } | { readonly error: string };

/**
 * A literal matcher over a stream: it keeps one character less than the pattern from the previous chunk, so a marker
 * split across two writes is still found, and it is independent of the truncated preview.
 */
export function streamMatcher(pattern: string): { push(chunk: string): void; matched(): boolean } {
  let tail = "";
  let hit = false;
  return {
    push(chunk) {
      if (hit) return;
      const window = tail + chunk;
      if (window.includes(pattern)) hit = true;
      tail = pattern.length > 1 ? window.slice(-(pattern.length - 1)) : "";
    },
    matched: () => hit,
  };
}

function preview(text: string): string {
  return text.length <= OUTPUT_PREVIEW_MAX ? text : `${text.slice(0, OUTPUT_PREVIEW_MAX)}…`;
}

// argv as given, no shell: the criterion is a command and its exit code, not a line a shell could reinterpret. The child
// runs in its own process group, so a timeout kills what it spawned too.
function runCommand(cmd: readonly string[], cwd: string, limitMs: number, pattern: string | undefined): Promise<Run> {
  const { promise, resolve } = Promise.withResolvers<Run>();
  const [program, ...args] = cmd;
  if (program === undefined) {
    resolve({ error: "an empty command" });
    return promise;
  }
  const child = spawn(program, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  let output = "";
  const matcher = pattern === undefined ? undefined : streamMatcher(pattern);
  // A chunk may end in the middle of a multibyte character; each stream decodes through its own decoder and is flushed
  // on close, so a marker's characters are never replaced by a split.
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  const collect = (text: string): void => {
    matcher?.push(text);
    if (output.length < OUTPUT_BUFFER_MAX) output += text.slice(0, OUTPUT_BUFFER_MAX - output.length);
  };
  const killGroup = (): void => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = setTimeout(killGroup, limitMs);
  child.stdout.on("data", (chunk: Buffer) => collect(stdoutDecoder.write(chunk)));
  child.stderr.on("data", (chunk: Buffer) => collect(stderrDecoder.write(chunk)));
  child.once("error", (error) => {
    clearTimeout(timer);
    resolve({ error: error.message });
  });
  child.once("close", (code, signal) => {
    clearTimeout(timer);
    collect(stdoutDecoder.end());
    collect(stderrDecoder.end());
    if (signal !== null) resolve({ error: `killed by ${signal}` });
    else resolve({ code: code ?? 1, output: preview(output), patternHit: matcher?.matched() ?? false });
  });
  return promise;
}

// The directory the Assignment's evidence lives in, checked once per judgement: missing means it cannot be checked.
async function workingDirProblem(workingDir: string | undefined, what: "run in" | "check in"): Promise<Judged | undefined> {
  if (workingDir === undefined || workingDir === "") return { status: "pending", detail: `no working directory to ${what}` };
  try {
    const info = await stat(workingDir);
    if (!info.isDirectory()) return { status: "pending", detail: `${workingDir} is not a directory` };
    return undefined;
  } catch {
    return { status: "pending", detail: "the working directory is gone" };
  }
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

// Every declared artifact condition is evaluated; one meeting does not excuse another failing, and one that cannot run
// keeps the whole check pending instead of reading as a pass.
function combine(results: readonly Judged[]): Judged {
  const unmet = results.filter((result) => result.status === "unmet");
  if (unmet.length > 0) return { status: "unmet", detail: unmet.map((result) => result.detail ?? "unmet").join("; ") };
  const pending = results.filter((result) => result.status === "pending");
  if (pending.length > 0) return { status: "pending", detail: pending.map((result) => result.detail ?? "cannot check").join("; ") };
  return { status: "met" };
}

async function judgeArtifact(path: string, digest: string | undefined, workingDir: string | undefined): Promise<Judged> {
  const problem = await workingDirProblem(workingDir, "check in");
  if (problem !== undefined) return problem;
  const file = artifactPath(path, workingDir as string);
  if (file === undefined) return { status: "unmet", detail: `${path} is outside the working directory` };
  try {
    const info = await stat(file);
    if (digest !== undefined) {
      if (!info.isFile()) return { status: "unmet", detail: `${path} is not a file` };
      const actual = sha256(await readFile(file));
      if (actual !== digest) return { status: "unmet", detail: `${path} hashed ${actual}` };
    }
    return { status: "met" };
  } catch {
    return { status: "unmet", detail: `${path} is missing` };
  }
}

async function judgePullRequest(pr: number, workingDir: string | undefined, limitMs: number): Promise<Judged> {
  const run = await runCommand(["gh", "pr", "view", String(pr), "--json", "state", "--jq", ".state"], workingDir ?? process.cwd(), limitMs, undefined);
  if ("error" in run) return { status: "pending", detail: run.error };
  const state = run.output.trim();
  if (run.code !== 0) return { status: "unmet", detail: state === "" ? `gh exited ${run.code}` : state };
  return state === "OPEN" ? { status: "met" } : { status: "unmet", detail: `pull request ${pr} is ${state || "unknown"}` };
}

export async function judgeCheck(check: PlanCheck, workingDir: string | undefined, limitMs = COMMAND_LIMIT_MS): Promise<Judged> {
  if ("cmd" in check) {
    const problem = await workingDirProblem(workingDir, "run in");
    if (problem !== undefined) return problem;
    const run = await runCommand(check.cmd, workingDir as string, limitMs, check.pattern);
    if ("error" in run) return { status: "pending", detail: run.error };
    const expected = check.expect ?? 0;
    if (run.code !== expected) return { status: "unmet", detail: `exit ${run.code}, expected ${expected}` };
    if (check.pattern !== undefined && !run.patternHit) return { status: "unmet", detail: `output did not contain ${JSON.stringify(check.pattern)}` };
    return { status: "met" };
  }
  if ("evidence" in check) return { status: "pending", detail: "an owner criterion waits for a person" };
  const declared: Judged[] = [];
  if (check.pr !== undefined) declared.push(await judgePullRequest(check.pr, workingDir, limitMs));
  if (check.path !== undefined) declared.push(await judgeArtifact(check.path, check.sha256, workingDir));
  if (declared.length === 0) return { status: "pending", detail: "a criterion with no check" };
  return combine(declared);
}

function statusesOf(results: Readonly<Record<string, PlanCriterionResult>>): Record<string, PlanCriterionStatus> {
  const statuses: Record<string, PlanCriterionStatus> = {};
  for (const [id, result] of Object.entries(results)) statuses[id] = result.status;
  return statuses;
}

/**
 * The oldest unclaimed request, made runnable: its own working directory is the evidence's home, so this never reads the
 * Ticket record's current dir (a later Assignment's value must not judge this one).
 */
export function claimOf(record: { readonly planJudgements?: Readonly<Record<string, PlanJudgement>> }): PlanJudgement | undefined {
  const next = Object.values(record.planJudgements ?? {})
    .filter((judgement) => judgement.status === "requested")
    .sort((a, b) => a.assignment - b.assignment)[0];
  return next === undefined ? undefined : { ...(JSON.parse(JSON.stringify(next)) as PlanJudgement), status: "running" };
}

async function claim(rt: Runtime, ticketId: string): Promise<PlanJudgement | undefined> {
  return rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      if (record.ticketId === "") return undefined;
      const next = claimOf(record);
      if (next === undefined) return undefined;
      record.planJudgements = { ...record.planJudgements, [String(next.assignment)]: next };
      return next;
    }, CTX),
  );
}

async function settle(rt: Runtime, ticketId: string, judged: PlanJudgement, results: Record<string, PlanCriterionResult>): Promise<void> {
  // A crash here leaves the claim `running`; the boot reconcile records it `interrupted` and never re-runs the commands.
  await rt.failpoint("judge.after-run");
  await rt.lock(ticketId, () =>
    rt.harness.commit(async (tx) => {
      const record = await tx.doc(TicketRecordDoc, ticketId, null);
      const current = record.planJudgements?.[String(judged.assignment)];
      if (current === undefined || current.status !== "running" || current.rev !== judged.rev) return;
      const at = rt.now();
      record.planJudgements = { ...record.planJudgements, [String(judged.assignment)]: { ...current, status: "done", results } };
      const card = record.plan;
      const ledger = await tx.doc(PlanLedgerDoc, ticketId, null);
      ledger.ticketId = ticketId;
      ledger.entries = [...ledger.entries, { rev: judged.rev, at, from: card?.state ?? "none", to: card?.state ?? "none", by: "auto", assignment: judged.assignment, criteria: statusesOf(results) }];
      // The verdict is history for this Assignment. The card takes its statuses only while it still holds that revision
      // and no later Assignment has started (a Resume resets them for its own ready Report).
      if (card === undefined || card.rev !== judged.rev || record.generations !== judged.assignment) return;
      record.plan = {
        ...card,
        criteria: card.criteria.map((criterion) => {
          const result = results[criterion.id];
          return result === undefined ? criterion : { ...criterion, status: result.status };
        }),
      };
    }, CTX),
  );
}

/** Runs every requested judgement for one Ticket, oldest Assignment first. Safe to call when there is none. */
export async function processJudgements(rt: Runtime, ticketId: string): Promise<void> {
  for (;;) {
    const claimed = await claim(rt, ticketId);
    if (claimed === undefined) return;
    const results: Record<string, PlanCriterionResult> = {};
    for (const criterion of claimed.criteria) {
      results[criterion.id] = criterion.kind === "owner" ? { status: "pending", detail: "an owner criterion waits for a person" } : await judgeCheck(criterion.check, claimed.workingDir);
    }
    await settle(rt, ticketId, claimed, results);
  }
}

/**
 * The boot reconcile: a request no process claimed runs now; a claim whose process died is recorded `interrupted`, with
 * the reason, because its commands may have had side effects and are never repeated automatically.
 */
export async function reconcileJudgements(rt: Runtime, records: readonly TicketRecord[]): Promise<void> {
  for (const record of records) {
    const ticketId = inputOf(record).ticketId;
    // Read first: an open whose Tickets have no judgement leaves the storage as it was.
    const snapshot = await rt.harness.snapshot(TicketRecordDoc, ticketId, CTX);
    const entries = Object.values(snapshot?.planJudgements ?? {});
    if (entries.some((judgement) => judgement.status === "running")) {
      await rt.lock(ticketId, () =>
        rt.harness.commit(async (tx) => {
          const doc = await tx.doc(TicketRecordDoc, ticketId, null);
          const running = Object.values(doc.planJudgements ?? {}).filter((judgement) => judgement.status === "running");
          if (running.length === 0) return;
          const next = { ...doc.planJudgements };
          for (const judgement of running) {
            next[String(judgement.assignment)] = { ...judgement, status: "interrupted", detail: "the process stopped while the checks ran; the commands are not repeated automatically" };
          }
          doc.planJudgements = next;
        }, CTX),
      );
    }
    if (entries.some((judgement) => judgement.status === "requested")) {
      // Start the runner, never wait for it: a slow check must not delay messengers, executors or the open itself.
      void processJudgements(rt, ticketId).catch(rt.reportExtension);
    }
  }
}
