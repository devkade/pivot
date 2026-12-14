// Isolated-host replay of the incidents behind #695: a steer delivered as a queue, an empty error tool result, and (in the
// host's own test) a stalled handover. Each replay runs in a temporary directory with a real telemetry.sqlite, reads the
// records back from that file, and reports where the run first diverged and what the records cost to keep.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { ObservationProfile } from "@pivot/core";
import { call, consoleTrigger, deferred, say, scripted, withPivot, withTimeout, type Scripted } from "@pivot/core/testing";
import { createFakeExecutor } from "@pivot/extension-api/testing";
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
