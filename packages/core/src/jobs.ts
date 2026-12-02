// Background shell jobs (`.scratch/main-never-blocks/spec.md`): a command the shell tool started in its own process
// group, with its output and its exit code in files, so it outlives the call that started it and Pivot itself. This
// module owns the record and the process; `job-task.ts` owns the state machine that watches and delivers one.
import { execFile } from "node:child_process";
import { open, readFile, rm } from "node:fs/promises";
import { promisify } from "node:util";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import { JobDoc, JobIndexDoc, type JobRecordValue } from "./docs.ts";
import { CoreError } from "./errors.ts";
import type { Runtime } from "./runtime-context.ts";
import { findTicketIn, inputOf, laneIn } from "./ticket-lookup.ts";

/** Who the job's result goes to. A Main job becomes a Ticket job at the handover; a Ticket job never changes owner. */
export type JobOwner = { readonly kind: "main" } | { readonly kind: "ticket"; readonly ticketId: string };

/** What the owning run was answering when the command started: what a handover builds its Ticket from. */
export type JobOrigin =
  | { readonly kind: "trigger"; readonly triggerRef: string; readonly threadKey: string; readonly text: string }
  | { readonly kind: "report"; readonly ticketId: string }
  | { readonly kind: "none" };

/** The process group and its two files. `startedAt` is `ps -o lstart=` text, which rules out a reused pid. */
export type JobProcess = { readonly pid: number; readonly startedAt: string; readonly out: string; readonly exit: string };

export type JobState =
  | { readonly kind: "running" }
  | { readonly kind: "finished"; readonly exitCode: number }
  | { readonly kind: "killed"; readonly reason: string }
  /** The group is gone and wrote no exit code: a reboot, an OOM kill, or a pid the record can no longer prove. */
  | { readonly kind: "lost" };

/** One job as a reader sees it. */
export interface JobView {
  readonly id: string;
  readonly command: string;
  readonly owner: JobOwner;
  readonly state: JobState;
  readonly startedAtMs: number;
  readonly out: string;
  readonly pid: number;
}

/** The reason a Ticket's end kills its jobs; `job-task.ts` reads it to stay silent instead of waking a dead Executor. */
export const KILLED_BY_TICKET_END = "ticket ended";

/** How many jobs the index keeps after they ended, so the page and `npm run status` can still show a recent one. */
export const JOBS_KEPT = 20;

/** Bytes of a job's captured output the delivered message carries. */
export const JOB_TAIL_BYTES = 4_000;

const run = promisify(execFile);

/** `ps -o lstart=` for one pid, or undefined when no such process runs. Pid reuse inside one second is not ruled out. */
export async function processStartedAt(pid: number): Promise<string | undefined> {
  try {
    const { stdout } = await run("ps", ["-o", "lstart=", "-p", String(pid)]);
    const text = stdout.trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Whether the recorded process is still the one that was started: same pid and same start time. */
export async function groupAlive(process: JobProcess): Promise<boolean> {
  return (await processStartedAt(process.pid)) === process.startedAt;
}

/**
 * Whether `job` names a process the shell runner could have started: alive with the recorded start time, leading its own
 * process group, and not Pivot itself. `shell_job_open` is reachable from codemode scripts too, so a recorded pid is
 * never trusted to be safe to kill on its word.
 */
export async function isJobGroupLeader(job: JobProcess): Promise<boolean> {
  if (job.pid <= 1 || job.pid === process.pid) return false;
  if (!(await groupAlive(job))) return false;
  try {
    const { stdout } = await run("ps", ["-o", "pgid=", "-p", String(job.pid)]);
    return Number.parseInt(stdout.trim(), 10) === job.pid;
  } catch {
    return false;
  }
}

/**
 * SIGKILL to the whole process group, so the command's own children go too, but only while the recorded process is
 * still the one that was started: a reused pid belongs to someone else. A group that is already gone is a no-op.
 */
export async function killGroup(job: JobProcess): Promise<void> {
  if (!(await isJobGroupLeader(job))) return;
  try {
    process.kill(-job.pid, "SIGKILL");
  } catch {
    // the group ended on its own between the check and this call; that is the state the caller wanted
  }
}

/** The exit code the wrapper wrote, or undefined while the command still runs. */
export async function readExitCode(path: string): Promise<number | undefined> {
  try {
    const parsed = Number.parseInt((await readFile(path, "utf8")).trim(), 10);
    return Number.isInteger(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The two facts a job's end is decided from. Injected only by tests that force the order they are read in. */
export type EndProbe = { readonly readExit: () => Promise<number | undefined>; readonly alive: () => Promise<boolean> };

/** The end of a job that is no longer running, or undefined while it runs. */
export async function jobEnd(job: JobProcess, probe: EndProbe = { readExit: () => readExitCode(job.exit), alive: () => groupAlive(job) }): Promise<JobState | undefined> {
  const first = await probe.readExit();
  if (first !== undefined) return { kind: "finished", exitCode: first };
  if (await probe.alive()) return undefined;
  // The collector writes the exit file before it exits, so a process seen gone ends the job with the file's content if
  // it exists at a read taken after that sighting; only a file still absent then makes the job lost.
  const last = await probe.readExit();
  return last !== undefined ? { kind: "finished", exitCode: last } : { kind: "lost" };
}

/** The last `JOB_TAIL_BYTES` bytes of the output file, decoded as UTF-8; "" when the file is gone. */
export async function readTail(path: string): Promise<string> {
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const position = Math.max(0, size - JOB_TAIL_BYTES);
      const tail = Buffer.alloc(size - position);
      const { bytesRead } = await file.read(tail, 0, tail.length, position);
      let start = 0;
      // Seeking can land inside a UTF-8 character whose first byte was outside the window.
      if (position > 0) while (start < bytesRead && (tail.readUInt8(start) & 0xc0) === 0x80) start += 1;
      return tail.toString("utf8", start, bytesRead);
    } finally {
      await file.close();
    }
  } catch {
    return "";
  }
}

export async function removeJobFiles(process: JobProcess): Promise<void> {
  await rm(process.out, { force: true });
  await rm(process.exit, { force: true });
}

export interface OpenJobInput {
  readonly command: string;
  readonly process: JobProcess;
  readonly owner: JobOwner;
  readonly origin: JobOrigin;
  readonly startedAtMs: number;
  /** Main only: when the job must become a Ticket. Null for a job no threshold applies to. */
  readonly handoverAtMs: number | null;
}

/**
 * Writes the record of a job that is already running and returns its id. The id counter and the list of running ids
 * live in one session document, because in-process code cannot scan a document family (docs.ts).
 */
export async function openJobIn(tx: Parameters<Parameters<Runtime["harness"]["commit"]>[0]>[0], input: OpenJobInput): Promise<string> {
  const index = await tx.doc(JobIndexDoc);
  index.seq += 1;
  const id = `j${index.seq}`;
  const record = await tx.doc(JobDoc, id, null);
  record.id = id;
  record.command = input.command;
  record.process = input.process;
  record.owner = input.owner;
  record.origin = input.origin;
  record.startedAtMs = input.startedAtMs;
  record.handoverAtMs = input.handoverAtMs;
  record.state = { kind: "running" };
  index.running.push(id);
  return id;
}

/** Moves a job out of the running list and into the recent one, bounded. Idempotent. */
export function retire(index: { running: string[]; recent: string[]; dropped?: string[] }, id: string): void {
  index.running = index.running.filter((item) => item !== id);
  if (!index.recent.includes(id)) index.recent.unshift(id);
  const overflow = index.recent.slice(JOBS_KEPT);
  index.recent = index.recent.slice(0, JOBS_KEPT);
  if (overflow.length > 0) index.dropped = [...(index.dropped ?? []), ...overflow];
}

/** Deletes the output and exit files of the jobs that fell out of the recent list. Idempotent: a repeat finds none. */
export async function deleteDroppedFiles(rt: Runtime): Promise<void> {
  const paths = await rt.harness.commit(async (tx) => {
    const index = await tx.doc(JobIndexDoc);
    const files: string[] = [];
    for (const id of index.dropped ?? []) {
      const record = await tx.doc(JobDoc, id, null);
      if (record.id !== "") files.push(record.process.out, record.process.exit);
    }
    index.dropped = [];
    return files;
  }, CTX);
  await Promise.all(paths.map((path) => rm(path, { force: true })));
}

export const viewOf = (record: JobRecordValue): JobView => ({
  id: record.id,
  command: record.command,
  owner: record.owner,
  state: record.state,
  startedAtMs: record.startedAtMs,
  out: record.process.out,
  pid: record.process.pid,
});

/** Every job still recorded as running, then the recent ones, newest first. */
export async function listJobs(rt: Runtime): Promise<readonly JobView[]> {
  return rt.harness.commit(async (tx) => {
    const index = await tx.doc(JobIndexDoc);
    const ids = [...index.running, ...index.recent];
    const views: JobView[] = [];
    for (const id of ids) {
      const record = await tx.doc(JobDoc, id, null);
      // Copied out of the document's draft: the draft's overlay stops working once the commit settles, and these views
      // are read by a caller long after that.
      if (record.id !== "") views.push(viewOf(JSON.parse(JSON.stringify(record)) as JobRecordValue));
    }
    return views;
  }, CTX);
}

/** Kills one job's process group and records why. A job that already ended is left as it is. */
export async function killJob(rt: Runtime, id: string, reason: string): Promise<void> {
  const pid = await rt.harness.commit(async (tx) => {
    const record = await tx.doc(JobDoc, id, null);
    if (record.id === "") throw new CoreError("invalid_input", `killJob: no job ${id}`);
    if (record.state.kind !== "running") return undefined;
    record.state = { kind: "killed", reason };
    retire(await tx.doc(JobIndexDoc), id);
    return { ...record.process };
  }, CTX);
  if (pid === undefined) return;
  await rt.failpoint("job.after-kill-commit");
  await killGroup(pid);
}

/** A Ticket that ends takes its running jobs with it (issue 02, "Ended by its owner"). Idempotent. */
export async function killJobsOfTicket(rt: Runtime, ticketId: string): Promise<void> {
  const pids = await rt.harness.commit(async (tx) => {
    const index = await tx.doc(JobIndexDoc);
    const killed: JobProcess[] = [];
    for (const id of [...index.running]) {
      const record = await tx.doc(JobDoc, id, null);
      if (record.id === "" || record.state.kind !== "running") continue;
      if (record.owner.kind !== "ticket" || record.owner.ticketId !== ticketId) continue;
      record.state = { kind: "killed", reason: KILLED_BY_TICKET_END };
      retire(index, id);
      killed.push({ ...record.process });
    }
    return killed;
  }, CTX);
  if (pids.length > 0) await rt.failpoint("job.after-kill-commit");
  for (const job of pids) await killGroup(job);
}

/** The Executor conversation of a Ticket's newest period, or null when it has none (ended, or never started one). */
export async function laneOfTicket(rt: Runtime, ticketId: string): Promise<ConversationId | null> {
  return rt.harness.commit(async (tx) => {
    const record = await findTicketIn(tx, ticketId);
    if (!record) return null;
    return (await laneIn(tx, record)) as ConversationId | null;
  }, CTX);
}

/** The ticketId a Ticket task carries, for a reader that holds only the task id. */
export const ticketIdOfTask = async (rt: Runtime, taskId: TaskId): Promise<string | undefined> =>
  rt.harness.commit(async (tx) => {
    const record = await tx.task(taskId);
    return record?.kind === "pivot.ticket" ? inputOf(record).ticketId : undefined;
  }, CTX);
