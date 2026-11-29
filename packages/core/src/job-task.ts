// The state machine of one background shell job: watch the process, hand a Main job over to a Ticket at its threshold,
// and announce the end to whoever owns it then (`.scratch/main-never-blocks/issues/02`).
//
// Not `abandonOnRestart`: after a restart the phase runs again and re-adopts the process from the record (pid plus
// start time), which is the whole restart story. The task carries no state of its own; the record is the state.
import { defineTask } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { JobDoc, JobIndexDoc, type JobDelivery } from "./docs.ts";
import { parseTriggerRef } from "./ids.ts";
import {
  deleteDroppedFiles,
  groupAlive,
  KILLED_BY_TICKET_END,
  killGroup,
  laneOfTicket,
  readExitCode,
  readTail,
  retire,
  type JobOwner,
  type JobState,
} from "./jobs.ts";
import { submitToExecutor } from "./executor-context.ts";
import type { Runtime } from "./runtime-context.ts";

/** How often the watch phase looks at the process and the clock. */
const WATCH_INTERVAL_MS = 1_000;

/** How many Ticket indexes a handover tries before giving up: each is a separate Ticket from the same message. */
const HANDOVER_INDEX_LIMIT = 50;

export type JobCheckpoint = { phase: "watch" } | { phase: "handover" } | { phase: "deliver" };

/** What a handover tells the Executor, so it works with the running job instead of starting the command again. */
export function handoverBrief(input: { readonly jobId: string; readonly text: string; readonly command: string; readonly out: string }): string {
  return [
    input.text,
    "",
    `The command behind this is already running in the background: ${input.command}`,
    `Its output so far is in ${input.out}.`,
    `Job ${input.jobId} is already running this command in the background and its result arrives as a message; do not run it again.`,
  ].join("\n");
}

/** The title a person sees on the start notice: the job and its command, not the first line of their message. */
export function jobTitle(jobId: string, command: string): string {
  const oneLine = command.replace(/\s+/g, " ").trim();
  return `Job ${jobId}: ${oneLine.length > 60 ? `${oneLine.slice(0, 57)}...` : oneLine}`;
}

/** The message the owner reads when the job ends. */
export function endText(id: string, state: JobState, tail: string, out: string, askedIn?: string): string {
  const head =
    state.kind === "finished"
      ? `[job ${id} finished] exit ${state.exitCode}`
      : state.kind === "killed"
        ? `[job ${id} killed] ${state.reason}`
        : `[job ${id} lost] the process is gone and wrote no exit code`;
  // Main answers a job's end with reply, and this is not an addressed message: name the thread the person asked in.
  const where = askedIn === undefined || askedIn === "" ? [] : [`asked in thread ${askedIn}; tell the person there with reply`];
  return [head, tail, `full output: ${out}`, ...where].join("\n");
}

const sleep = (rt: { setTimer(callback: () => void, delayMs: number): () => void }, ms: number): Promise<void> =>
  new Promise((resolve) => void rt.setTimer(resolve, ms));

/** What a handover did. `killed`: there was no person's message to build a Ticket from, so the job was stopped instead. */
export type Handover = { readonly kind: "ticket"; readonly ticketId: string } | { readonly kind: "killed" } | { readonly kind: "ended" };

/**
 * Moves a running Main job to a Ticket of its own, or stops it when its run was answering no person. The one code path
 * for both callers: the watch phase at the threshold, and `shell_job_open` for a command that was already past it.
 * `remember` makes the created ticketId durable before the record is written, so a crash in between cannot open a second
 * Ticket on the rerun; a caller that cannot crash passes the id straight back.
 */
export async function handoverJob(runtime: Runtime, jobId: string, remember: (ticketId: string) => Promise<string>): Promise<Handover> {
  const record = await runtime.harness.snapshot(JobDoc, jobId, CTX);
  if (record === undefined || record.state.kind !== "running") return { kind: "ended" };
  if (record.owner.kind === "ticket") return { kind: "ticket", ticketId: record.owner.ticketId };
  const origin = record.origin;
  if (origin.kind !== "trigger") {
    // Nothing a person said to build a brief from, and a job with no end is a leak: stop it and tell Main.
    await killGroup(record.process);
    await runtime.harness.commit(async (tx) => {
      (await tx.doc(JobDoc, jobId, null)).state = { kind: "killed", reason: "no person's message to start a ticket from" };
      retire(await tx.doc(JobIndexDoc), jobId);
    }, CTX);
    return { kind: "killed" };
  }
  const parsed = parseTriggerRef(origin.triggerRef);
  if (parsed === undefined) throw new Error(`job ${jobId}: the recorded triggerRef ${origin.triggerRef} cannot be parsed`);
  const brief = handoverBrief({ jobId, text: origin.text, command: record.command, out: record.process.out });
  let ticketId: string | undefined;
  // The index is part of a Ticket's identity: a repeat of the same (trigger, index) returns the Ticket that already
  // exists, so the first index that is really created is this job's own Ticket.
  for (let index = 1; index <= HANDOVER_INDEX_LIMIT && ticketId === undefined; index += 1) {
    const result = await runtime.api.createTicket({ source: parsed.source, triggerId: parsed.triggerId, index, brief, title: jobTitle(jobId, record.command) });
    if (result.created) ticketId = result.ticketId;
  }
  if (ticketId === undefined) throw new Error(`job ${jobId}: no free ticket index under ${HANDOVER_INDEX_LIMIT}`);
  const owner: JobOwner = { kind: "ticket", ticketId: await remember(ticketId) };
  await runtime.harness.commit(async (tx) => {
    const stored = await tx.doc(JobDoc, jobId, null);
    stored.owner = owner;
    stored.handoverAtMs = null;
  }, CTX);
  return { kind: "ticket", ticketId: owner.ticketId };
}

export function createJobTask(runtimeOf: () => Runtime) {
  return defineTask<{ jobId: string }, JobCheckpoint, null>({
    name: "pivot.job",
    version: 1,
    initial: () => ({ phase: "watch" }),
    phases: {
      watch: async (task, rt, context) => {
        const id = task.input.jobId;
        for (;;) {
          if (rt.signal.aborted) return;
          const record = await rt.snapshot(JobDoc, id, context);
          if (record === undefined) {
            await rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
            return;
          }
          if (record.state.kind !== "running") {
            // Finishes a kill whose Pivot died between its commit and the signal (issue #47); a repeat is a no-op.
            if (record.state.kind === "killed") await killGroup(record.process);
            await rt.commit(() => ({ status: "running", checkpoint: { phase: "deliver" } }), context);
            return;
          }
          const exitCode = await readExitCode(record.process.exit);
          const ended: JobState | undefined =
            exitCode !== undefined ? { kind: "finished", exitCode } : (await groupAlive(record.process)) ? undefined : { kind: "lost" };
          if (ended !== undefined) {
            await rt.commit(async (tx) => {
              const stored = await tx.doc(JobDoc, id, null);
              // A kill decided between the read and this commit (a Ticket ending, a person on the page) wins: it knows
              // why the group is gone, and this phase only inferred it.
              if (stored.state.kind === "running") stored.state = ended;
              retire(await tx.doc(JobIndexDoc), id);
              return { status: "running", checkpoint: { phase: "deliver" } };
            }, context);
            return;
          }
          if (record.owner.kind === "main" && record.handoverAtMs !== null && rt.now() >= record.handoverAtMs) {
            await rt.commit(() => ({ status: "running", checkpoint: { phase: "handover" } }), context);
            return;
          }
          await sleep(rt, WATCH_INTERVAL_MS);
        }
      },

      handover: async (task, rt, context) => {
        const done = await handoverJob(runtimeOf(), task.input.jobId, (ticketId) => rt.memo<string>("ticket", ticketId, context));
        const next: JobCheckpoint = done.kind === "ticket" ? { phase: "watch" } : { phase: "deliver" };
        await rt.commit(() => ({ status: "running", checkpoint: next }), context);
      },

      deliver: async (task, rt, context) => {
        const runtime = runtimeOf();
        const id = task.input.jobId;
        const record = await rt.snapshot(JobDoc, id, context);
        const terminal = { status: "terminal", outcome: { status: "completed", result: null } } as const;
        if (record === undefined || record.deliveredTo !== undefined) {
          await rt.commit(() => terminal, context);
          return;
        }
        const askedIn = record.owner.kind === "main" && record.origin.kind === "trigger" ? record.origin.threadKey : undefined;
        const text = endText(id, record.state, await readTail(record.process.out), record.process.out, askedIn);
        const silent = record.state.kind === "killed" && record.state.reason === KILLED_BY_TICKET_END;
        let delivered: JobDelivery = { kind: "nobody" };
        if (!silent && record.owner.kind === "main") {
          const conversation = await rt.conversation(rt.conversationId, context);
          await conversation?.submit(
            {
              type: "input",
              content: text,
              requestId: `job:${id}`,
              whenBusy: "followUp",
              entry: { kind: "pivot.job", data: { jobId: id, state: record.state.kind } },
            },
            context,
          );
          delivered = { kind: "main" };
        } else if (!silent && record.owner.kind === "ticket") {
          const lane = await laneOfTicket(runtime, record.owner.ticketId);
          // A Ticket that ended has no lane to wake; the record keeps the result for the page and `npm run status`.
          if (lane !== null) {
            await submitToExecutor(runtime, record.owner.ticketId, lane, text, `job:${id}`);
            delivered = { kind: "ticket", ticketId: record.owner.ticketId };
          }
        }
        // Before the terminal commit: a crash between the two reruns this phase, and a repeat finds nothing to delete.
        await deleteDroppedFiles(runtime);
        await rt.commit(async (tx) => {
          (await tx.doc(JobDoc, id, null)).deliveredTo = delivered;
          return terminal;
        }, context);
      },
    },
    abort: (_task, rt, context) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
  });
}

export type JobTask = ReturnType<typeof createJobTask>;
