// Isolated-host replay of the incidents behind #695: a steer delivered as a queue, an empty error tool result, and (in the
// host's own test) a stalled handover. Each replay runs in a temporary directory with a real telemetry.sqlite, reads the
// records back from that file, and reports where the run first diverged and what the records cost to keep.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { ObservationProfile } from "@pivot/core";
import { call, CONSOLE_SOURCE, consoleTrigger, deferred, parseTrigger, say, scripted, ticketIdOf, withPivot, withTimeout, workDirEnv, type Scripted } from "@pivot/core/testing";
import { createFakeExecutor, waitUntil } from "@pivot/extension-api/testing";
import { openTelemetry } from "@pivot/host";

/** One stored telemetry span, read straight from `telemetry.sqlite` so the reader sees what the store holds. */
export interface ReplayRecord {
  readonly name: string;
  readonly traceId: string;
  readonly attributes: Record<string, unknown>;
  readonly links: readonly { readonly trace_id?: string; readonly span_id?: string }[];
  readonly startedMs: number;
  readonly endedMs: number;
}

/** One replay's answer and the records it rests on, formatted verbatim for a report. */
export interface ReplayAnswer {
  readonly incident: string;
  readonly answer: string;
  readonly records: readonly string[];
}

/** Every span stored in a telemetry store, oldest first. */
export function readTelemetryRecords(path: string, name?: string): ReplayRecord[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = (name === undefined
      ? db.prepare("SELECT name, trace_id, attributes, links, started_us, ended_us FROM telemetry_spans ORDER BY started_us, rowid").all()
      : db.prepare("SELECT name, trace_id, attributes, links, started_us, ended_us FROM telemetry_spans WHERE name = ? ORDER BY started_us, rowid").all(name)) as {
      name: string;
      trace_id: string;
      attributes: string | null;
      links: string | null;
      started_us: number;
      ended_us: number;
    }[];
    return rows.map((row) => ({
      name: row.name,
      traceId: row.trace_id,
      attributes: JSON.parse(row.attributes ?? "{}") as Record<string, unknown>,
      links: JSON.parse(row.links ?? "[]") as { trace_id?: string; span_id?: string }[],
      startedMs: Number(row.started_us) / 1000,
      endedMs: Number(row.ended_us) / 1000,
    }));
  } finally {
    db.close();
  }
}

/** One record as one line: its name, its attributes and the spans it links to. */
export function formatRecord(record: ReplayRecord): string {
  const links = record.links.map((link) => `${link.trace_id ?? "?"}/${link.span_id ?? "?"}`);
  return `${record.name} ${JSON.stringify(record.attributes)}${links.length === 0 ? "" : ` links=${links.join(",")}`}`;
}

/** What the records cost to keep: rows and bytes of each span name, and the store file's size. */
export interface RecordCost {
  readonly fileBytes: number;
  readonly rows: number;
  readonly bytes: number;
  readonly byName: Readonly<Record<string, { readonly rows: number; readonly bytes: number }>>;
}

export async function recordCost(path: string): Promise<RecordCost> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT name, COUNT(*) AS rows,
           SUM(LENGTH(id) + LENGTH(trace_id) + COALESCE(LENGTH(parent_id), 0) + LENGTH(COALESCE(attributes, '')) + LENGTH(COALESCE(events, '')) + LENGTH(COALESCE(links, '')) + LENGTH(COALESCE(status, ''))) AS bytes
         FROM telemetry_spans GROUP BY name ORDER BY name`,
      )
      .all() as { name: string; rows: number; bytes: number }[];
    const byName: Record<string, { rows: number; bytes: number }> = {};
    let total = 0;
    let count = 0;
    for (const row of rows) {
      byName[row.name] = { rows: Number(row.rows), bytes: Number(row.bytes) };
      total += Number(row.bytes);
      count += Number(row.rows);
    }
    return { fileBytes: (await stat(path)).size, rows: count, bytes: total, byName };
  } finally {
    db.close();
  }
}

// How long the held run goes on after the steered message arrives: enough that `wait.ms` is a measured wait.
const HOLD_MS = 300;

/** A Main whose first request holds until `gate` opens; then either a tool boundary or a plain answer ends the run. */
function heldMain(withBoundary: boolean): { main: Scripted; gate: ReturnType<typeof deferred<void>>; started: ReturnType<typeof deferred<void>> } {
  const gate = deferred<void>();
  const started = deferred<void>();
  const main: Scripted = scripted(async (_last, index) => {
    if (index === 0) {
      started.resolve();
      await gate.promise;
      // A tool call is the boundary a steer joins. A plain answer ends the run, so a steered message waits for the next.
      return withBoundary ? call("read_tickets", {}) : say("answered");
    }
    return say("answered");
  });
  return { main, gate, started };
}

/** What the records say about one steered message: chosen mode, admission, placement and the wait. */
export interface SteerAnswer extends ReplayAnswer {
  readonly chosen: unknown;
  readonly admission: unknown;
  readonly placedRun: unknown;
  readonly firstRun: number | undefined;
  readonly waitMs: unknown;
  /** True when the busy period that placed it was already going when the message was queued: the run that was going. */
  readonly joined: boolean;
  /** True when Durable's admission span links the span the message was received under. */
  readonly linked: boolean;
}

/**
 * Replay a person's message sent as `steer` while a Main run is going. With `withBoundary` the run reaches a tool call,
 * where Durable places a steer into the same run; without it the run answers in plain text and the steer is placed by the
 * next run, which is how a steer became a queue.
 */
export async function replaySteerAsQueue(home: string, options: { readonly profile?: ObservationProfile; readonly withBoundary?: boolean } = {}): Promise<SteerAnswer> {
  const profile = options.profile ?? "dev";
  const path = join(home, "telemetry.sqlite");
  const telemetry = await openTelemetry(path, 2);
  try {
    const { main, gate, started } = heldMain(options.withBoundary === true);
    await withPivot({ main, executor: createFakeExecutor(), inputMode: "queue", telemetry: telemetry.context, observationProfile: profile }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("first", "start a long run"));
      await withTimeout(started.promise, "the first Main request");
      const steered = await core.receive(consoleTrigger("second", "stop what you are doing"), { inputMode: "steer" });
      if (steered.inputMode !== "steer") throw new Error("this replay needs a message that resolved to steer");
      // Hold the run a moment so the wait the records measure is visible, not a rounding error.
      await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
      gate.resolve();
      await probe.mainIdle();
    });
  } finally {
    await telemetry.close();
  }

  const records = readTelemetryRecords(path);
  const received = records.find((record) => record.name === "pivot.receive" && record.attributes.triggerId === "second");
  // The relay's request key is a hash of the trigger, so the records are joined by the trigger reference they carry.
  const submission = records.filter((record) => record.name === "pivot.submission" && String(record.attributes.trigger ?? "").endsWith(":second"));
  const placed = submission.find((record) => record.attributes.stage === "placed");
  const admission = records.find((record) => record.name === "pi.durable.submit" && record.attributes["submission.id"] === submission[0]?.attributes.submission);
  const firstRun = Math.min(...records.filter((record) => record.name === "pivot.run" && record.attributes.kind === "pi.generation").map((record) => Number(record.attributes.task)));
  // trigger → submission: Durable's admission span links the span the message was received under.
  const linked = admission?.links.some((link) => link.trace_id === received?.traceId) === true;
  const kept = [...(received === undefined ? [] : [received]), ...submission, ...(admission === undefined ? [] : [admission])].map(formatRecord);
  const chosen = received?.attributes["input.mode"];
  const waitMs = placed?.attributes["wait.ms"];
  // `joined` is the submission record's own answer: the busy period that placed it was already going when it was queued.
  const joined = placed?.attributes.joined === true;
  const answer = [
    `chosen steer at receive: input.choice=${String(received?.attributes["input.choice"])} input.setting=${String(received?.attributes["input.setting"])} mode=${String(chosen)} whenBusy=${String(received?.attributes["input.whenBusy"])}`,
    `admitted as ${String(admission?.attributes.result)} (pi.durable.submit submission.id=${String(admission?.attributes["submission.id"])})`,
    `placed by run ${String(placed?.attributes.run)} after wait.ms=${String(waitMs)} as entry ${String(placed?.attributes.entry)} joined=${String(placed?.attributes.joined)}`,
    joined
      ? `first divergence: none; the steer joined the run that was going (run ${String(firstRun)} first) at its tool boundary`
      : `first divergence: placement (the mode was steer and the admission queued it); the run going first (task ${String(firstRun)}) reached no boundary, so the next run (task ${String(placed?.attributes.run)}) placed it after ${String(waitMs)} ms`,
  ].join("; ");
  return { incident: "steer delivered as queue", answer, records: kept, chosen, admission: admission?.attributes.result, placedRun: placed?.attributes.run, firstRun, waitMs, joined, linked };
}

/** A durable tool that fails with an empty result: #640's empty error tool result, made in the open. */
function emptyFailureExtension() {
  return defineExtension({
    name: "pivot.qa.empty-failure",
    tools: [
      defineTool({
        name: "empty_failure",
        description: "Fails with no output at all",
        parameters: { type: "object", properties: {} } as never,
        execute: async () => ({ output: [], isError: true }),
      }),
    ],
  });
}

/**
 * Replay a tool result that is an error with nothing in it: Main calls a tool that returns `isError` and an empty output
 * list. The record of the committed entry is what tells that apart from a text error.
 */
export async function replayEmptyToolResult(home: string, options: { readonly profile?: ObservationProfile } = {}): Promise<ReplayAnswer & { readonly shape: unknown; readonly isError: unknown }> {
  const profile = options.profile ?? "dev";
  const path = join(home, "telemetry.sqlite");
  const telemetry = await openTelemetry(path, 2);
  try {
    const main: Scripted = scripted((_last, index) => (index === 0 ? call("empty_failure", {}) : say("recovered")));
    await withPivot({ main, executor: createFakeExecutor(), mainAgent: emptyFailureExtension(), telemetry: telemetry.context, observationProfile: profile, messengerless: true }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("first", "call the failing tool"));
      await probe.mainIdle();
    });
  } finally {
    await telemetry.close();
  }
  const records = readTelemetryRecords(path, "pivot.tool.result");
  const record = records[0];
  const kept = records.map(formatRecord);
  const answer =
    `shape=${String(record?.attributes.shape)} is_error=${String(record?.attributes.is_error)} blocks=${String(record?.attributes.blocks)} text.len=${String(record?.attributes["text.len"])} tool=${String(record?.attributes["tool.name"])} call=${String(record?.attributes["tool.call"])}; ` +
    `first divergence: the tool's own result is empty with is_error set (shape ${String(record?.attributes.shape)}), not a conversion that dropped text`;
  return { incident: "empty error tool result", answer, records: kept, shape: record?.attributes.shape, isError: record?.attributes.is_error };
}

/** The telemetry path one replay keeps its store in. */
export const telemetryPathOf = (home: string): string => join(home, "telemetry.sqlite");


/** What the records say over one Ticket's lifetime: its idle intervals, its runs, and the delivery that carried a submission. */
export interface TicketAnswer extends ReplayAnswer {
  readonly ticketId: string;
  readonly idleReasons: readonly string[];
  readonly idleMs: readonly unknown[];
  readonly runTasks: readonly unknown[];
  readonly runTickets: readonly unknown[];
  readonly handoffSubmission: unknown;
  readonly handoffDelivery: unknown;
}

// How long the Ticket's background command runs: past the threshold that detaches it as a job, short enough to wait for.
const JOB_SLEEP_SECONDS = 3;
const FIRST_MESSAGE = "run a slow command and wait";
const ANSWER_MESSAGE = "the range is 1..10";

/**
 * Replay a whole Ticket in an isolated host: the built-in Executor starts a background job, ends its run, reports blocked with
 * a question a person must answer, then reports ready. The records show the Ticket idle reasons (job, then person), its
 * runs with the Ticket they belong to, and the delivery handoff naming the submission it became.
 */
export async function replayTicketPath(home: string, options: { readonly profile?: ObservationProfile } = {}): Promise<TicketAnswer> {
  const profile = options.profile ?? "dev";
  const path = join(home, "telemetry.sqlite");
  const telemetry = await openTelemetry(path, 2);
  const ticketId = ticketIdOf(CONSOLE_SOURCE, "m1", 0);
  const builtin = { workRoot: join(home, "work"), agentHome: join(home, "home") };
  try {
    // Main opens the Ticket from the first message; the person's answer is one Main relays without creating another.
    const main: Scripted = scripted((last) => {
      if (last.role === "toolResult") return say("ok");
      const trigger = parseTrigger(last.text);
      if (trigger !== undefined && last.text.includes(FIRST_MESSAGE)) return call("create_ticket", { triggerRef: trigger.ref, brief: "run a slow command and wait for it" });
      if (last.text.startsWith("[report ticket ")) return say("noted");
      return say("ok");
    });
    // The Executor's calls in order: the shell command that becomes a job, a plain answer that ends the run (idle on the
    // job), the blocked Report with its question (idle on a person), then the ready Report after the person answered.
    const exec: Scripted = scripted((_last, index) => {
      if (index === 0) return call("bash", { command: `echo job-output-here; sleep ${JOB_SLEEP_SECONDS}` });
      if (index === 2) return call("report", { state: "blocked", text: "which range should the loop cover?", question: "which range?" });
      if (index === 4) return call("report", { state: "ready", text: "the range is covered", evidence: "range 1..10" });
      return say("waiting");
    });
    await withPivot(
      {
        main,
        exec,
        builtin,
        bashBackgroundSeconds: 1,
        env: workDirEnv,
        telemetry: telemetry.context,
        observationProfile: profile,
        messengerless: true,
      },
      async ({ core }) => {
        await core.receive(consoleTrigger("m1", FIRST_MESSAGE));
        await waitUntil(async () => (await core.jobs()).some((job) => job.state.kind === "running"), "the Ticket's background job");
        // The job's end reaches the Ticket as a delivery, its run reports blocked, and the Ticket waits on a person. The
        // wait is the time after the run ended with the question open, so the run has to end first: the summary has no
        // `activity` once no run is going, and it has to stay that way across polls rather than between two model calls.
        await waitUntil(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "blocked", "the Ticket to report blocked");
        await withTimeout(exec.whenCalls(4), "the Executor's closing request after the blocked Report");
        let quiet = 0;
        await waitUntil(async () => {
          quiet = (await core.read({ kind: "ticket", ticketId }))?.activity === undefined ? quiet + 1 : 0;
          return quiet >= 5;
        }, "the Executor's run to end while the question is open");
        await core.receive(consoleTrigger("m2", ANSWER_MESSAGE));
        const handed = await core.deliver({ ticketId, source: CONSOLE_SOURCE, triggerId: "m2", answers: ["q1"] });
        if (handed.result !== "delivered" && handed.result !== "resumed") throw new Error(`the answer was not handed over: ${handed.result}`);
        await waitUntil(async () => (await core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the Ticket's result");
      },
    );
  } finally {
    await telemetry.close();
  }
  const records = readTelemetryRecords(path);
  const idle = records.filter((record) => record.name === "pivot.ticket.idle" && record.attributes.ticket === ticketId);
  const runs = records.filter((record) => record.name === "pivot.run");
  const handoff = records.filter((record) => record.name === "pivot.deliver.handoff");
  const withSubmission = handoff.find((record) => typeof record.attributes.submission === "number");
  const kept = [...idle, ...handoff].map(formatRecord);
  const idleReasons = idle.map((record) => String(record.attributes.reason));
  const answer = [
    `idle reasons ${idleReasons.join(" → ")} with idle.ms ${idle.map((record) => String(record.attributes["idle.ms"])).join(", ")}`,
    `pivot.run on the Ticket: ${runs.filter((record) => record.attributes.ticket === ticketId).map((record) => `${String(record.attributes.kind)}:${String(record.attributes.task)}=${String(record.attributes.stage)}`).join(", ")}`,
    `pivot.deliver.handoff ${handoff.map((record) => `${String(record.attributes.delivery)} submission=${String(record.attributes.submission)}`).join(", ")}`,
  ].join("; ");
  return {
    incident: "Ticket path: idle reasons, runs and the delivery submission",
    answer,
    records: kept,
    ticketId,
    idleReasons,
    idleMs: idle.map((record) => record.attributes["idle.ms"]),
    runTasks: runs.filter((record) => record.attributes.ticket === ticketId).map((record) => record.attributes.task),
    runTickets: runs.map((record) => record.attributes.ticket),
    handoffSubmission: withSubmission?.attributes.submission,
    handoffDelivery: withSubmission?.attributes.delivery,
  };
}
