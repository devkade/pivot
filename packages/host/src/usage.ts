import { readUsage, submissionKindOf, SUBMISSION_RECORD, type SubmissionKind, type UsageCall, type UsageFacts, type UsageTicket } from "@pivot/core";
import { openSqliteStorage, querySnapshot, withSnapshot } from "./storage.ts";

// `pnpm --filter @pivot/host run usage`: how fast, how many turns, how much, read from what Pivot keeps. Durable state gives
// the history back to the first day (core usage.ts); the request spans in telemetry.sqlite add the time to the first
// chunk, for as long as they are kept. Read only, from snapshots. Times are durations; days are in the instance's zone.

/** A request span's timing, by the response id its entry carries. */
interface RequestTiming {
  readonly responseId: string;
  readonly firstChunkMs?: number;
  readonly durationMs: number;
}

/** One cache warm (#545, cache-keeper.ts): a one-token replay of a live run's last request. Its spend is real, its call
 * is not a real request, so telemetry keeps it under its own span name and this report lists it apart, inside the totals. */
export interface WarmCall {
  readonly at: number;
  readonly role: "main" | "executor";
  readonly provider: string;
  readonly model: string;
  readonly ticketId?: string;
  readonly cost: number;
  readonly stop: string;
}

const CACHE_WARM_SPAN = "pi.ai.cache_warm";

/**
 * One submission's queue wait (#701), as the `pivot.submission` record measured it: from admission to the entry it was
 * placed as. A recovered placement whose admission expired counts as queued with unknown duration.
 * An immediate placement carries neither field.
 */
export interface QueueWait {
  readonly role: "main" | "executor";
  readonly kind: SubmissionKind;
  readonly waitMs?: number;
  readonly unknown?: true;
}

interface UsageInput {
  readonly facts: UsageFacts;
  readonly timings: readonly RequestTiming[];
  readonly warms?: readonly WarmCall[];
  readonly waits?: readonly QueueWait[];
}

// Storage.close takes a context; a snapshot read has nothing to cancel.
const CLOSE = { signal: new AbortController().signal } as never;

export async function readUsageOf(storagePath: string, telemetryPath: string, since: number): Promise<UsageInput> {
  const facts = await withSnapshot(storagePath, async (snapshot) => {
    const storage = await openSqliteStorage(snapshot);
    try {
      return await readUsage(storage, { since });
    } finally {
      await storage.close?.(CLOSE);
    }
  });
  const rows =
    (await querySnapshot<{ attributes: string | null; events: string | null; started_us: number; ended_us: number }>(
      telemetryPath,
      "SELECT attributes, events, started_us, ended_us FROM telemetry_spans WHERE name = 'pi.ai.request' AND started_us >= ?",
      since * 1000,
    ).catch(() => undefined)) ?? [];
  const timings: RequestTiming[] = [];
  for (const row of rows) {
    const attributes = JSON.parse(row.attributes ?? "{}") as Record<string, unknown>;
    const responseId = attributes["response.id"];
    if (typeof responseId !== "string") continue;
    // `pi.ai.first_chunk`'s offset from the span start is `time_ms` in chord's store.
    const events = JSON.parse(row.events ?? "[]") as { name?: string; time_ms?: number; timeMs?: number }[];
    const first = events.find((event) => event.name === "pi.ai.first_chunk");
    const firstChunkMs = first?.time_ms ?? first?.timeMs;
    timings.push({ responseId, durationMs: (Number(row.ended_us) - Number(row.started_us)) / 1000, ...(typeof firstChunkMs === "number" ? { firstChunkMs } : {}) });
  }
  const warmRows =
    (await querySnapshot<{ attributes: string | null; started_us: number }>(
      telemetryPath,
      "SELECT attributes, started_us FROM telemetry_spans WHERE name = ? AND started_us >= ?",
      CACHE_WARM_SPAN,
      since * 1000,
    ).catch(() => undefined)) ?? [];
  // The window limits placements. An admission before the window may still explain a recovered placement.
  const submissionRows = (await querySnapshot<SubmissionRow>(telemetryPath,
    `SELECT attributes, started_us FROM telemetry_spans WHERE name = ? AND
      (started_us >= ? OR CASE WHEN json_valid(attributes) THEN json_extract(attributes, '$.stage') = 'queued' END)`,
    SUBMISSION_RECORD, since * 1000,
  ).catch(() => undefined)) ?? [];
  return { facts, timings, warms: warmCallsOf(warmRows), waits: queueWaitsOf(submissionRows, facts.mainConversation) };
}

type SubmissionRow = { readonly attributes: string | null; readonly started_us?: number };

/** The queue waits the `pivot.submission` records measured, one per placed submission (#701). */
export function queueWaitsOf(rows: readonly SubmissionRow[], mainConversation: number | undefined): QueueWait[] {
  const queued = new Map<string, { at: number; trigger: unknown }>();
  const placements: { attributes: Record<string, unknown>; key: string; at: number | undefined }[] = [];
  for (const row of rows) {
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(row.attributes ?? "{}") as Record<string, unknown>;
    } catch {
      // A row chord wrote is JSON; anything else tells nothing about a wait.
      continue;
    }
    if (!attributes || (attributes.stage !== "queued" && attributes.stage !== "placed")) continue;
    const key = JSON.stringify([attributes.conversation, attributes.submission, attributes.request]);
    if (attributes.stage === "placed") placements.push({ attributes, key, at: row.started_us });
    else if (typeof attributes.submission === "number" && row.started_us !== undefined) queued.set(key, { at: row.started_us, trigger: attributes.trigger });
  }
  return placements.map(({ attributes, key, at }) => {
    const admission = queued.get(key);
    const measured = attributes["wait.ms"];
    const waitMs = typeof measured === "number" && Number.isFinite(measured) ? measured
      : admission && at !== undefined && at >= admission.at ? (at - admission.at) / 1000 : undefined;
    return {
      role: mainConversation !== undefined && attributes.conversation === mainConversation ? "main" : "executor",
      kind: submissionKindOf(attributes.request, attributes.trigger ?? admission?.trigger),
      ...(waitMs !== undefined ? { waitMs } : attributes["wait.recovered"] === true || admission ? { unknown: true as const } : {}),
    };
  });
}

/** The cache-warm spans (cache-keeper.ts) as calls: role, model, cost and stop, as the span recorded them. */
export function warmCallsOf(rows: readonly { readonly attributes: string | null; readonly started_us: number }[]): WarmCall[] {
  const warms: WarmCall[] = [];
  for (const row of rows) {
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(row.attributes ?? "{}") as Record<string, unknown>;
    } catch {
      // A row chord wrote is JSON; anything else tells nothing about the warm.
      continue;
    }
    const ticketId = attributes["pivot.ticket"];
    const text = (value: unknown): string => (typeof value === "string" ? value : "?");
    warms.push({
      at: Number(row.started_us) / 1000,
      role: attributes["pivot.role"] === "main" ? "main" : "executor",
      provider: text(attributes.provider),
      model: text(attributes.model),
      ...(typeof ticketId === "string" ? { ticketId } : {}),
      cost: typeof attributes["cost.total"] === "number" ? attributes["cost.total"] : 0,
      stop: text(attributes.stop),
    });
  }
  return warms;
}

// --- the arithmetic ---------------------------------------------------------------------------------------------

export function percentile(values: readonly number[], p: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const low = Math.floor(at);
  const below = sorted[low] ?? 0;
  return below + ((sorted[Math.min(low + 1, sorted.length - 1)] ?? below) - below) * (at - low);
}

const COLD_WRITE_TOKENS = 100_000;
// Anthropic's default prompt cache lives five minutes; a write after a longer gap is the cache having gone cold.
const CACHE_TTL_MS = 5 * 60_000;

interface TicketRow {
  readonly ticket: UsageTicket;
  readonly wallMs?: number;
  readonly firstReportMs?: number;
  readonly firstReadyMs?: number;
  readonly turns: number;
  readonly tools: number;
  readonly toolErrors: number;
  readonly cost: number;
  readonly modelMs: number;
  readonly blockedReports: number;
  /** From each blocked Report to the next hand-over (or the end); undefined when no Report was blocked. */
  readonly personWaitMs?: number;
}

// From each blocked Report to the next hand-over after it (else the Ticket's end), the spans merged so two blocked
// Reports before one answer count the wait once. Undefined when no Report blocked, or when a hand-over's time is unknown.
export function waitedOnPerson(ticket: UsageTicket): number | undefined {
  // A hand-over with no time (recorded before #286) could have ended any of the waits.
  if (ticket.untimedDeliveries > 0) return undefined;
  const spans = ticket.reports.flatMap((report) => {
    if (!report.blocked) return [];
    const until = ticket.deliveries.find((at) => at >= report.at) ?? ticket.endedAt;
    return until === undefined ? [] : [[report.at, until] as const];
  });
  if (spans.length === 0) return undefined;
  let total = 0;
  let reach = Number.NEGATIVE_INFINITY;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const start = Math.max(from, reach);
    if (to > start) total += to - start;
    reach = Math.max(reach, to);
  }
  return total;
}

function byTicket<T extends { readonly ticketId?: string }>(items: readonly T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    if (item.ticketId === undefined) continue;
    const list = map.get(item.ticketId);
    if (list === undefined) map.set(item.ticketId, [item]);
    else list.push(item);
  }
  return map;
}

export function ticketRows(facts: UsageFacts): TicketRow[] {
  const callsOf = byTicket(facts.calls);
  const toolsOf = byTicket(facts.tools.filter((tool) => tool.role === "executor"));
  return facts.tickets.map((ticket) => {
    const calls = callsOf.get(ticket.ticketId) ?? [];
    const tools = toolsOf.get(ticket.ticketId) ?? [];
    const firstReport = ticket.reports[0];
    const firstReady = ticket.reports.find((report) => report.state === "ready" || report.state === "failed" || report.state === "dropped");
    const blocked = ticket.reports.filter((report) => report.blocked);
    const personWaitMs = waitedOnPerson(ticket);
    return {
      ticket,
      ...(ticket.firstEndedAt === undefined ? {} : { wallMs: ticket.firstEndedAt - ticket.startedAt }),
      ...(firstReport === undefined ? {} : { firstReportMs: firstReport.at - ticket.startedAt }),
      ...(firstReady === undefined ? {} : { firstReadyMs: firstReady.at - ticket.startedAt }),
      turns: calls.length,
      tools: tools.length,
      toolErrors: tools.filter((tool) => tool.isError).length,
      cost: calls.reduce((total, call) => total + call.cost, 0),
      modelMs: calls.reduce((total, call) => total + call.durationMs, 0),
      blockedReports: blocked.length,
      ...(personWaitMs === undefined ? {} : { personWaitMs }),
    };
  });
}

type ColdCause = "idle" | "warm" | "first";
export const coldCauseOf = (call: UsageCall): ColdCause => (call.idleGapMs === undefined ? "first" : call.idleGapMs > CACHE_TTL_MS ? "idle" : "warm");
export const isColdWrite = (call: UsageCall): boolean => call.cacheWrite >= COLD_WRITE_TOKENS;

// --- the text ---------------------------------------------------------------------------------------------------

const seconds = (ms: number | undefined): string => (ms === undefined ? "-" : ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)}h` : ms >= 600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 1000).toFixed(1)}s`);
const dollars = (value: number | undefined): string => (value === undefined ? "-" : `$${value.toFixed(2)}`);
const p5090 = (values: readonly number[], show: (value: number | undefined) => string): string =>
  values.length === 0 ? "n=0" : `n=${values.length} p50 ${show(percentile(values, 0.5))} p90 ${show(percentile(values, 0.9))} max ${show(values.reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY))}`;
const pad = (text: string, width: number): string => (text.length >= width ? text : text + " ".repeat(width - text.length));
const lpad = (text: string, width: number): string => (text.length >= width ? text : " ".repeat(width - text.length) + text);

const dayFormats = new Map<string, Intl.DateTimeFormat>();
/** Calendar date in the selected zone for grouping usage. */
export function dayIn(ms: number, timeZone: string): string {
  let format = dayFormats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormats.set(timeZone, format);
  }
  return format.format(ms);
}

type Show = { readonly timeZone: string; readonly since: number; readonly asOf: number };

function ticketSection(facts: UsageFacts, show: Show): string[] {
  const rows = ticketRows(facts);
  const lines = ["", `tickets (${rows.length}):`];
  lines.push(`  ${pad("started", 10)} ${pad("ticket", 34)} ${pad("final", 8)} ${lpad("wall", 6)} ${lpad("runs", 4)} ${lpad("1st rep", 7)} ${lpad("1st fin", 7)} ${lpad("turns", 5)} ${lpad("tools", 5)} ${lpad("err", 3)} ${lpad("cost", 7)} ${lpad("blk", 3)} ${lpad("waited", 6)}  skills`);
  for (const row of rows) {
    const name = `${row.ticket.slug === undefined ? "" : `${row.ticket.slug.slice(0, 20)}-`}${row.ticket.ticketId}`;
    lines.push(
      `  ${pad(dayIn(row.ticket.startedAt, show.timeZone).slice(5), 10)} ${pad(name, 34)} ${pad(row.ticket.final ?? "open", 8)} ${lpad(seconds(row.wallMs), 6)} ${lpad(String(row.ticket.runs), 4)} ${lpad(seconds(row.firstReportMs), 7)} ${lpad(seconds(row.firstReadyMs), 7)} ${lpad(String(row.turns), 5)} ${lpad(String(row.tools), 5)} ${lpad(String(row.toolErrors), 3)} ${lpad(dollars(row.cost), 7)} ${lpad(String(row.blockedReports), 3)} ${lpad(seconds(row.personWaitMs), 6)}  ${row.ticket.skills.join(",") || "-"}`,
    );
  }
  const count = (value: number | undefined) => String(Math.round(value ?? 0));
  const known = (values: (number | undefined)[]) => values.flatMap((value) => (value === undefined ? [] : [value]));
  lines.push(
    `  wall time ${p5090(known(rows.map((row) => row.wallMs)), seconds)}`,
    `  first report ${p5090(known(rows.map((row) => row.firstReportMs)), seconds)}`,
    `  turns ${p5090(rows.map((row) => row.turns), count)}; tools ${p5090(rows.map((row) => row.tools), count)}`,
    `  cost ${p5090(rows.map((row) => row.cost), dollars)}; total ${dollars(rows.reduce((total, row) => total + row.cost, 0))}`,
    `  resumed after ending: ${rows.filter((row) => row.ticket.runs > 1).length}; with a blocked Report: ${rows.filter((row) => row.blockedReports > 0).length}; person wait ${p5090(known(rows.map((row) => row.personWaitMs)), seconds)}`,
  );
  return lines;
}

function spendSection(facts: UsageFacts, warms: readonly WarmCall[], show: Show): string[] {
  const byDay = new Map<string, { main: number; executor: number }>();
  const add = (at: number, role: "main" | "executor", cost: number) => {
    const day = dayIn(at, show.timeZone);
    const entry = byDay.get(day) ?? { main: 0, executor: 0 };
    entry[role] += cost;
    byDay.set(day, entry);
  };
  for (const call of facts.calls) add(call.at, call.role, call.cost);
  // Cache warming is real spend (#545): counted here with the requests, and listed apart in its own section.
  for (const warm of warms) add(warm.at, warm.role, warm.cost);
  const lines = ["", "spend by day (main / executors, cache warming included):"];
  for (const [day, spend] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) lines.push(`  ${day}  ${lpad(dollars(spend.main), 8)} ${lpad(dollars(spend.executor), 8)}`);
  const total = (role: "main" | "executor") =>
    facts.calls.filter((call) => call.role === role).reduce((sum, call) => sum + call.cost, 0) + warms.filter((warm) => warm.role === role).reduce((sum, warm) => sum + warm.cost, 0);
  lines.push(`  total     ${lpad(dollars(total("main")), 8)} ${lpad(dollars(total("executor")), 8)}`);
  return lines;
}

function modelSection(input: UsageInput): string[] {
  const timing = new Map(input.timings.map((item) => [item.responseId, item]));
  const firstChunk = (call: UsageCall) => (call.responseId === undefined ? undefined : timing.get(call.responseId)?.firstChunkMs);
  const groups = new Map<string, UsageCall[]>();
  for (const call of input.facts.calls) {
    const key = `${call.role} ${call.model}`;
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [call]);
    else list.push(call);
  }
  const lines = ["", "model calls (time to first chunk from telemetry spans; tokens/s after the first chunk where known):"];
  for (const [key, calls] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const ttfc = calls.flatMap((call) => (firstChunk(call) === undefined ? [] : [firstChunk(call) ?? 0]));
    // Only where the first chunk is known: a whole-call rate mixed in would move with telemetry retention.
    const speed = calls.flatMap((call) => {
      const first = firstChunk(call);
      const streaming = first === undefined ? 0 : call.durationMs - first;
      return call.output > 50 && streaming > 0 ? [call.output / (streaming / 1000)] : [];
    });
    const prompt = calls.map((call) => call.input + call.cacheRead + call.cacheWrite);
    lines.push(
      `  ${key}: ${calls.length} calls, ${calls.filter((call) => call.stop === "error" || call.stop === "aborted").length} error/aborted; duration ${p5090(calls.map((call) => call.durationMs), seconds)}`,
      `    ttfc ${p5090(ttfc, seconds)}; tok/s after the first chunk p50 ${Math.round(percentile(speed, 0.5) ?? 0)} (n=${speed.length}); prompt tokens p50 ${Math.round(percentile(prompt, 0.5) ?? 0)}; cost/call p50 ${dollars(percentile(calls.map((call) => call.cost), 0.5))}`,
    );
  }
  return lines;
}

function coldSection(facts: UsageFacts): string[] {
  const cold = facts.calls.filter(isColdWrite);
  const cost = (calls: readonly UsageCall[]) => dollars(calls.reduce((sum, call) => sum + call.cost, 0));
  const lines = ["", `cold-cache rewrites (cache write >= ${COLD_WRITE_TOKENS} tokens): ${cold.length} calls, ${cost(cold)} of ${cost(facts.calls)}`];
  // Grouped by the gap before the call only: past the default 5-min cache lifetime, within it (the prefix changed: a
  // restart, a prompt edit, a compaction), or a conversation's first call. Costs are the calls' whole cost.
  const labels = { idle: "after a gap over 5 min", warm: "after a gap of 5 min or less", first: "a conversation's first call" } as const;
  for (const cause of ["idle", "warm", "first"] as const) {
    const some = cold.filter((call) => coldCauseOf(call) === cause);
    lines.push(`  ${labels[cause]}: ${some.length}, ${cost(some)}`);
  }
  return lines;
}

function answerSection(facts: UsageFacts): string[] {
  const after = (pick: (answer: UsageFacts["answers"][number]) => number | undefined) =>
    facts.answers.flatMap((answer) => {
      const at = pick(answer);
      return at === undefined ? [] : [at - answer.receivedAt];
    });
  return [
    "",
    `answers to a person (${facts.answers.length} messages):`,
    `  queue (received -> in Main's conversation) ${p5090(after((answer) => answer.enteredAt), seconds)}`,
    `  first response ${p5090(after((answer) => answer.firstResponseAt), seconds)}`,
    `  first answer (text, reply or create_ticket) ${p5090(after((answer) => answer.answeredAt), seconds)}`,
  ];
}

function toolSection(facts: UsageFacts): string[] {
  const byTool = new Map<string, { n: number; errors: number; ms: number[] }>();
  for (const tool of facts.tools) {
    const key = `${tool.role} ${tool.tool}`;
    const entry = byTool.get(key) ?? { n: 0, errors: 0, ms: [] };
    entry.n += 1;
    if (tool.isError) entry.errors += 1;
    if (tool.durationMs !== undefined) entry.ms.push(tool.durationMs);
    byTool.set(key, entry);
  }
  const lines = ["", "tools (most used first):"];
  for (const [key, entry] of [...byTool].sort(([, a], [, b]) => b.n - a.n).slice(0, 15)) {
    lines.push(`  ${pad(key, 28)} ${lpad(String(entry.n), 5)} calls ${lpad(String(entry.errors), 4)} errors (${((entry.errors / entry.n) * 100).toFixed(1)}%); ${p5090(entry.ms, seconds)}`);
  }
  return lines;
}

// Cache warming (#545), listed apart so turning it on and off can be read side by side: the warm calls it sent and
// what they cost, then the cold rewrites they exist to remove (the ones after a gap past the cache's lifetime). Warm
// spend is already inside the spend section's totals; this section only names it.
function warmSection(input: UsageInput): string[] {
  const warms = input.warms ?? [];
  const total = warms.reduce((sum, warm) => sum + warm.cost, 0);
  const lines = ["", `cache warming (one-token replays, from telemetry spans kept by telemetry.retentionDays): ${warms.length} calls, ${dollars(total)}`];
  const groups = new Map<string, { n: number; cost: number }>();
  for (const warm of warms) {
    const key = `${warm.role} ${warm.provider}/${warm.model}`;
    const entry = groups.get(key) ?? { n: 0, cost: 0 };
    entry.n += 1;
    entry.cost += warm.cost;
    groups.set(key, entry);
  }
  for (const [key, entry] of [...groups].sort(([a], [b]) => a.localeCompare(b))) lines.push(`  ${key}: ${entry.n} calls, ${dollars(entry.cost)}`);
  const idle = input.facts.calls.filter((call) => isColdWrite(call) && coldCauseOf(call) === "idle");
  lines.push(`  against cold-cache rewrites after a gap over 5 min: ${idle.length} calls, ${dollars(idle.reduce((sum, call) => sum + call.cost, 0))}`);
  return lines;
}

// The queue wait (#701): a submission admitted while its conversation ran waits for the boundary that places it. Per kind,
// how many placements there were, how many of them waited, and the tail of those waits: the measurement a budget policy
// for Main's queue is read from.
function queueSection(waits: readonly QueueWait[]): string[] {
  if (waits.length === 0) return [];
  const groups = new Map<string, { readonly role: string; readonly kind: string; placed: number; queued: number[]; unknown: number }>();
  for (const wait of waits) {
    const key = `${wait.role} ${wait.kind}`;
    const group = groups.get(key) ?? { role: wait.role, kind: wait.kind, placed: 0, queued: [], unknown: 0 };
    group.placed += 1;
    if (wait.waitMs !== undefined) group.queued.push(wait.waitMs);
    else if (wait.unknown) group.unknown++;
    groups.set(key, group);
  }
  const lines = ["", "queue wait (admission to placement by kind, from pivot.submission placed records):"];
  const rows = [...groups.values()].sort((a, b) => b.queued.length + b.unknown - a.queued.length - a.unknown || a.role.localeCompare(b.role) || a.kind.localeCompare(b.kind));
  for (const row of rows) {
    const queued = row.queued;
    const over5 = queued.filter((wait) => wait > 5000).length;
    const summary =
      queued.length === 0
        ? row.unknown ? `unknown ${row.unknown}` : "none waited"
        : `p50 ${seconds(percentile(queued, 0.5))} p90 ${seconds(percentile(queued, 0.9))} p99 ${seconds(percentile(queued, 0.99))} max ${seconds(Math.max(...queued))}; over 5s ${over5}`;
    lines.push(`  ${pad(`${row.role} ${row.kind}`, 20)} placed ${lpad(String(row.placed), 6)} queued ${lpad(String(queued.length + row.unknown), 5)}  ${summary}${row.unknown && queued.length ? `; unknown ${row.unknown}` : ""}`);
  }
  return lines;
}

export function formatUsage(input: UsageInput, show: Show): string[] {
  const from = show.since === 0 ? "the first record" : new Date(show.since).toISOString();
  return [
    `pivot usage: since ${from}, as of ${new Date(show.asOf).toISOString()}; costs are the model catalogue's estimates`,
    ...ticketSection(input.facts, show),
    ...spendSection(input.facts, input.warms ?? [], show),
    ...modelSection(input),
    ...coldSection(input.facts),
    ...warmSection(input),
    ...answerSection(input.facts),
    ...toolSection(input.facts),
    ...queueSection(input.waits ?? []),
  ];
}
