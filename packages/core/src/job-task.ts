// The state machine of one background shell job: watch the process, and announce its end to its owner, Main or the
// Executor of the Ticket whose shell started it (`.scratch/main-never-blocks/issues/02`).
//
// Not `abandonOnRestart`: after a restart the phase runs again and re-adopts the process from the record (pid plus
// start time), which is the whole restart story. The task carries no state of its own; the record is the state.
import { defineTask, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { JobDoc, JobIndexDoc, type JobDelivery, type JobState } from "./docs.ts";
import { deliverJobEnd } from "./deliver.ts";
import { automaticMode, queuedFollowUp } from "./input-mode.ts";
import { deleteDroppedFiles, KILLED_BY_TICKET_END, jobEnd, killGroup, readTail, retire, watching } from "./jobs.ts";
import type { Runtime } from "./runtime-context.ts";

// A running job's exit file is read this often (#704): the file is one cheap read, and a job's end reaches its Ticket a
// fraction of a second sooner than a once-a-second look would. The liveness check is a `ps` of its own, so it keeps its
// own slower cadence.
const POLL_MS = 200;
const LIVENESS_INTERVAL_MS = 1_000;

// How long delivery keeps asking a Ticket that has not reached its Executor's start since this open. Past it the record
// ends with nobody told: a Ticket whose Executor never comes up must not hold one commit a second for ever, and the
// result stays in the record for the page and `pnpm --filter @pivot/host run status`.
const DELIVER_WAIT_MS = 5 * 60_000;

// `handover` was the phase that moved a Main job to a Ticket of its own; a task a host stopped in it resumes watching.
type JobCheckpoint = { phase: "watch" } | { phase: "handover" } | { phase: "deliver" };

/** The message the owner reads when the job ends. */
function endText(id: string, state: JobState, tail: string, out: string, askedIn?: string): string {
  const head =
    state.kind === "finished"
      ? `[job ${id} finished] exit ${state.exitCode}`
      : state.kind === "killed"
        ? `[job ${id} killed] ${state.reason}`
        : `[job ${id} lost] the process is gone and wrote no exit code`;
  // Main answers a job's end with reply, and this is not an addressed message: name the thread the person asked in.
  const where = askedIn === undefined || askedIn === "" ? [] : [`asked in thread ${askedIn}; tell the person there with reply`];
  return [head, tail, `captured output: ${out}`, ...where].join("\n");
}

const sleep = (rt: { setTimer(callback: () => void, delayMs: number): () => void }, ms: number): Promise<void> =>
  new Promise((resolve) => void rt.setTimer(resolve, ms));

export function createJobTask(runtimeOf: () => Runtime) {
  return defineTask<{ jobId: string }, JobCheckpoint, null>({
    name: "pivot.job",
    version: 1,
    initial: () => ({ phase: "watch" }),
    phases: {
      watch: async (task, rt, context) => {
        const id = task.input.jobId;
        let watch: { pid: number; startedAt: string; probe: ReturnType<typeof watching> } | undefined;
        for (;;) {
          if (rt.signal.aborted) return;
          const record = await rt.snapshot(JobDoc, id, context);
          if (record === undefined) {
            await rt.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
            return;
          }
          if (record.state.kind !== "running") {
            await rt.commit(() => ({ status: "running", checkpoint: { phase: "deliver" } }), context);
            return;
          }
          const { pid, startedAt } = record.process;
          if (watch?.pid !== pid || watch.startedAt !== startedAt) {
            watch = { pid, startedAt, probe: watching(record.process, LIVENESS_INTERVAL_MS, () => rt.now()) };
          }
          const ended = await jobEnd(record.process, watch.probe);
          if (ended !== undefined) {
            await rt.commit(async (tx) => {
              const stored = await tx.doc(JobDoc, id, null);
              // A kill decided between the read and this commit (a Ticket ending, a person on the page) wins: it knows
              // why the group is gone, and this phase only inferred it.
              if (stored.state.kind === "running") {
                stored.state = ended;
                stored.endedAtMs = rt.now();
              }
              retire(await tx.doc(JobIndexDoc), id);
              return { status: "running", checkpoint: { phase: "deliver" } };
            }, context);
            return;
          }
          await sleep(rt, POLL_MS);
        }
      },

      handover: async (_task, rt, context) => {
        await rt.commit(() => ({ status: "running", checkpoint: { phase: "watch" } }), context);
      },

      deliver: async (task, rt, context) => {
        const runtime = runtimeOf();
        const id = task.input.jobId;
        const record = await rt.snapshot(JobDoc, id, context);
        const terminal = { status: "terminal", outcome: { status: "completed", result: null } } as const;
        // Every checkpoint reaches delivery; retry a committed kill even when the watch phase did not run.
        if (record?.state.kind === "killed") await killGroup(record.process);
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
          // #701: a job's end joins a run that is going at its next boundary once that run has outlasted the wait budget,
          // and waits for its end before that (`automaticWhenBusy` decides the same for the other automatic inputs).
          const ahead = queuedFollowUp((await rt.snapshot(InboxDoc, rt.conversationId, context))?.items ?? []);
          const first = ahead ? undefined : (await rt.snapshot(LiveDoc, rt.conversationId, context))?.run?.first;
          const started = first === undefined ? undefined : (await rt.entry(first, context))?.model?.[0]?.timestamp;
          const whenBusy = ahead ? "followUp" : automaticMode(typeof started === "number" ? started : undefined, rt.now());
          // The submission record takes its mode from this admission (#695).
          runtime.observations.admitted(`job:${id}`, { whenBusy });
          await conversation?.submit(
            {
              type: "input",
              content: text,
              requestId: `job:${id}`,
              whenBusy, onAbort: "keep",
              entry: { kind: "pivot.job", data: { jobId: id, state: record.state.kind } },
            },
            context,
          );
          delivered = { kind: "main" };
        } else if (!silent && record.owner.kind === "ticket") {
          const ticketId = record.owner.ticketId;
          // A Ticket that ended has nobody to wake; the record keeps the result for the page and `pnpm --filter @pivot/host run status`. One
          // whose Executor has not started since this open (a restart) is asked again until it has, within DELIVER_WAIT_MS.
          const giveUpAt = rt.now() + DELIVER_WAIT_MS;
          for (;;) {
            if (rt.signal.aborted) return;
            const outcome = await deliverJobEnd(runtime, ticketId, text, `job:${id}`);
            if (outcome === "delivered") delivered = { kind: "ticket", ticketId };
            if (outcome !== "later") break;
            if (rt.now() >= giveUpAt) break;
            await sleep(rt, POLL_MS);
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
