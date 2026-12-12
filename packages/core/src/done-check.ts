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
  | { readonly kind: "none" }
  | { readonly kind: "accepted"; readonly line: string }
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

/** Reads what the gate needs and, when a check is due, runs it and records the result: an accepted Report gets a line, a refused one its fields. */
export async function runDoneCheck(rt: Runtime, ticketId: string): Promise<DoneCheckOutcome> {
  const runner: DoneChecks | undefined = rt.options.doneChecks;
  if (runner === undefined) return { kind: "none" };

  const due = await rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record || isEnded(record)) return undefined;
    // Only a period that has its settle sleep can end here: an earlier Assignment's late report must measure nothing.
    if (checkpointOf(record)?.phase !== "settle") return undefined;
    const state = await tx.doc(TicketStateDoc, record.id as TaskId);
    if (state.stopping === true || state.result !== null) return undefined;
    const command = inputOf(record).doneWhen;
    if (command === undefined || command.trim() === "") return undefined;
    // Where the Executor works: the worktree or directory the period recorded, so the check runs on the work the Report is
    // about. The host resolves an absent one to the Ticket's own directory.
    const recordDoc = await tx.doc(TicketRecordDoc, ticketId, null);
    // Plain values, copied here: a document handle is only readable inside the commit that read it.
    const done = state.doneCheck;
    return {
      taskId: record.id as TaskId,
      command,
      dir: recordDoc.workingDir === "" ? null : (recordDoc.workingDir ?? null),
      done:
        done === undefined
          ? undefined
          : { refusals: done.refusals, passed: done.passed, last: { command: done.last.command, exitCode: done.last.exitCode, timedOut: done.last.timedOut, output: done.last.output, durationMs: done.last.durationMs } },
    };
  }, CTX);
  if (due === undefined) return { kind: "none" };

  // Measured already: a crash can lose the Report's own commit, and the measurement is the expensive half.
  if (due.done?.passed === true) return { kind: "accepted", line: doneCheckEvidenceLine(due.done.last) };
  // The last refusal said the next ready is accepted: a check that keeps failing is not run a sixth time.
  if (due.done !== undefined && due.done.refusals > MAX_DONE_CHECK_REFUSALS) return { kind: "accepted", line: doneCheckEvidenceLine(due.done.last) };

  const startedAt = rt.now();
  const measured = await runner.run({ command: due.command, ticketId, dir: due.dir });
  const stored: StoredDoneCheck = {
    command: due.command,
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
    if (!record || isEnded(record) || (record.id as number) !== (due.taskId as number)) return undefined;
    const state = await tx.doc(TicketStateDoc, due.taskId);
    // A stop was decided, or another Report recorded the result, while the command ran: the measurement is stale and
    // nothing changes here. The Report's own commit then answers "ignored", as it would have anyway.
    if (state.stopping === true || state.result !== null) return undefined;
    const refusals = (state.doneCheck?.refusals ?? 0) + (passed ? 0 : 1);
    const done: DoneCheckState = { refusals, passed, last: stored };
    state.doneCheck = done;
    return { refusals };
  }, CTX);

  if (decided === undefined) return { kind: "none" };
  if (passed || decided.refusals > MAX_DONE_CHECK_REFUSALS) return { kind: "accepted", line: doneCheckEvidenceLine(stored) };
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
