// The Ticket's done-when gate (`create_ticket`'s `doneWhen`): before the core records a `ready` Report it runs one command
// in the Ticket's directory and measures it. The core does not judge completion, and this does not change that: the gate
// never keeps a Ticket open on its own. It refuses a ready Report only to hand the command's own output back to the session
// that can still fix it, and after the last round it accepts the Report with the failing result attached as evidence.
//
// The command runs in the Ticket's own directory, so a passing check was run on the work the Report is about. Nothing about
// a Ticket without a `doneWhen` changes: the runner is never called and no evidence line is added.

import type { TaskId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { TicketRecordDoc, TicketStateDoc, type DoneCheckState, type StoredDoneCheck } from "./docs.ts";
import type { DoneChecks } from "./options.ts";
import type { Runtime } from "./runtime-context.ts";
import { checkpointOf, findTicketIn, inputOf, isEnded } from "./ticket-lookup.ts";

/** Ready Reports refused with the check's output before the next one is accepted with the failure attached. */
export const MAX_DONE_CHECK_REFUSALS = 5;

/** How much of the command's output end the model and the person are shown. The runner keeps more; this is what a reader gets. */
export const DONE_CHECK_OUTPUT_CHARS = 3000;

/** The longest check command a Ticket may carry. A ticket's check is one line naming a command, not a script. */
export const DONE_WHEN_MAX_CHARS = 500;

/** What one gate call decided: nothing to measure, an evidence line, or a refusal with what it measured. */
export type DoneCheckOutcome =
  | { readonly kind: "stale"; readonly taskId?: TaskId }
  | { readonly kind: "none"; readonly taskId: TaskId }
  | { readonly kind: "accepted"; readonly taskId: TaskId; readonly line: string }
  | { readonly kind: "refused"; readonly check: RefusedDoneCheck };

/** The fields a refused ready Report hands back, which the report tool turns into the session's feedback. */
export interface RefusedDoneCheck {
  readonly command: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly output: string;
  readonly round: number;
  readonly maxRounds: number;
}

/** The end of a command's output: a check that fails explains it last, and a cut says so, so nobody reads a fragment as the whole story. */
export function outputEnd(text: string, max: number = DONE_CHECK_OUTPUT_CHARS): string {
  const trimmed = text.trimEnd();
  if (trimmed.length <= max) return trimmed;
  return `[…${trimmed.length - max} characters omitted…]\n${trimmed.slice(trimmed.length - max)}`;
}

const elapsed = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`);

/** The evidence line the core writes beside what the Executor claimed: who measured it, what ran, and what it returned. */
export function doneCheckEvidenceLine(stored: StoredDoneCheck): string {
  const verdict = stored.exitCode === 0 && !stored.timedOut ? "passed" : "failed";
  const how = stored.timedOut ? "was stopped at its time limit" : `exited ${stored.exitCode}`;
  const head = `[done-when] \`${stored.command}\` ${verdict}: ${how} after ${elapsed(stored.durationMs)} in the ticket's directory (measured by Pivot).`;
  return stored.output === "" ? head : `${head}\n${stored.output}`;
}

/** What the Executor reads when its ready Report is refused: the same run fixes the cause, so no round trip is spent. */
export function doneCheckRefusalText(check: RefusedDoneCheck): string {
  const why = check.timedOut ? "was stopped at its time limit" : `exited ${check.exitCode}`;
  const left = check.maxRounds - check.round;
  const after =
    left <= 0
      ? "This was the last round: the next ready report is accepted with this result attached as evidence."
      : `${left} ${left === 1 ? "round" : "rounds"} left before a ready report is accepted with this result attached.`;
  const output = check.output === "" ? "It printed nothing." : `Its output ends with:\n${check.output}`;
  return `done_check_failed: the ticket's done-when check refused this ready report (round ${check.round} of ${check.maxRounds}) because \`${check.command}\` ${why}. Fix the cause and report ready again. ${after}\n${output}`;
}

// Submissions that overlap in one period share a measurement, including the last allowed run.
const running = new WeakMap<Runtime, Map<TaskId, Promise<DoneCheckOutcome>>>();

/** Validate the submission before spending a round, then bind the outcome to this period through the Report commit. */
export async function runDoneCheck(rt: Runtime, ticketId: string, validate: (seq: number) => void): Promise<DoneCheckOutcome> {
  const runner = rt.options.doneChecks;

  const due = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return { kind: "stale" } as const;
    const taskId = record.id as TaskId;
    if (checkpointOf(record)?.phase !== "settle") return { kind: "stale", taskId } as const;
    const state = await tx.doc(TicketStateDoc, taskId);
    if (state.stopping === true || state.result !== null) return { kind: "stale", taskId } as const;
    const command = inputOf(record).doneWhen;
    if (runner === undefined || !command?.trim()) return { kind: "none", taskId } as const;
    // Where the Executor works: the worktree or directory the period recorded, so the check runs on the work the Report is
    // about. The host resolves an absent one to the Ticket's own directory.
    const recordDoc = await tx.doc(TicketRecordDoc, ticketId, null);
    validate(recordDoc.reportSeq + 1);
    const done = state.doneCheck;
    if (done && (done.passed || done.refusals >= MAX_DONE_CHECK_REFUSALS)) {
      return { kind: "accepted", taskId, line: doneCheckEvidenceLine(done.last) } as const;
    }
    return { kind: "run", taskId, runner, command, dir: recordDoc.workingDir || null } as const;
  }, CTX);
  if (due.kind !== "run") return due;
  const { taskId } = due;
  const checks = running.get(rt) ?? new Map<TaskId, Promise<DoneCheckOutcome>>();
  const pending = checks.get(taskId);
  if (pending) return pending;
  running.set(rt, checks);
  const measurement = measure(rt, ticketId, due);
  checks.set(taskId, measurement);
  try {
    return await measurement;
  } finally {
    checks.delete(taskId);
  }
}

async function measure(rt: Runtime, ticketId: string, due: { taskId: TaskId; runner: DoneChecks; command: string; dir: string | null }): Promise<DoneCheckOutcome> {
  const { taskId, runner, command, dir } = due;
  const startedAt = rt.now();
  const measured = await runner.run({ command, ticketId, dir });
  const stored: StoredDoneCheck = {
    command,
    exitCode: measured.exitCode,
    timedOut: measured.timedOut,
    output: outputEnd(measured.output),
    durationMs: Math.max(0, rt.now() - startedAt),
  };
  const passed = measured.exitCode === 0 && !measured.timedOut;

  const decided = await rt.harness.commit(async (tx) => {
    // Read the record first: a stop can end this period's task while the command runs, and a terminal task's own state
    // document cannot be read. `isEnded` is what says the period that would record a result is gone.
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record) || record.id !== taskId) return undefined;
    const state = await tx.doc(TicketStateDoc, taskId);
    // A stop was decided, or another Report recorded the result, while the command ran: the measurement is stale and
    // nothing changes here. The Report's own commit then answers "ignored", as it would have anyway.
    if (state.stopping === true || state.result !== null) return undefined;
    const refusals = (state.doneCheck?.refusals ?? 0) + (passed ? 0 : 1);
    const done: DoneCheckState = { refusals, passed, last: stored };
    state.doneCheck = done;
    return { refusals };
  }, CTX);

  if (decided === undefined) return { kind: "stale", taskId };
  if (passed) return { kind: "accepted", taskId, line: doneCheckEvidenceLine(stored) };
  return {
    kind: "refused",
    check: {
      command: stored.command,
      exitCode: stored.exitCode,
      timedOut: stored.timedOut,
      output: stored.output,
      round: decided.refusals,
      maxRounds: MAX_DONE_CHECK_REFUSALS,
    },
  };
}
