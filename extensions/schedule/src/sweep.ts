// One look at the schedules: which are due, what a fire did, and the one commit that records it. Firing comes first and
// the commit after it, so a crash in between repeats a due slot rather than skipping it, and the core's dedupe by
// (entry, triggerId) makes the repeat harmless.
import type { Clock, HealthEntry, Receive, SourceContext, SourceDelivery, ThreadKey, Trigger } from "@pivot/extension-api";
import { fireTrigger, lateMinutes, type FireSentence } from "./fire.ts";
import { wallClock, zonedParts } from "./zone.ts";
import { endNoticeTrigger, skipNoticeTrigger, type SkipSentence } from "./notice.ts";
import { nextDueAfter, slotsDue } from "./next-due.ts";
import { isDeepStrictEqual } from "node:util";
import { commitScheduleState, readScheduleState, scheduleOf, ScheduleVersionError, VERSION_MISMATCH, withItem, type EndReason, type FireKind, type RefusalWhy, type ScheduleItem, type ScheduleState } from "./store.ts";

/** One thing that happened during a look, in the words the host log carries. */
export type ScheduleEvent =
  | { readonly type: "tick-done"; readonly active: number; readonly due: number; readonly fired: number }
  | { readonly type: "fired"; readonly id: string; readonly nominalDueMs: number; readonly kind: FireKind; readonly why?: RefusalWhy; readonly missed: number; readonly lateMs: number }
  | { readonly type: "ended"; readonly id: string; readonly reason: EndReason }
  | { readonly type: "clock-back"; readonly now: number; readonly lastSweepAtMs: number }
  | { readonly type: "store-failed"; readonly error: unknown }
  | { readonly type: "fire-failed"; readonly id: string; readonly error: unknown }
  | { readonly type: "skipped-stale"; readonly id: string; readonly nominalDueMs: number; readonly ageMs: number }
  | { readonly type: "skipped-capped"; readonly id: string; readonly firesToday: number }
  | { readonly type: "paused-auto"; readonly id: string; readonly failures: number }
  | { readonly type: "pruned"; readonly count: number }
  | { readonly type: "notice-failed"; readonly id: string; readonly error: unknown };

/** What one look did, for a test and for the health board. */
export interface SweepSummary {
  readonly status: "done" | "skipped-clock-back" | "store-failed" | "version-mismatch";
  readonly due: number;
  readonly fired: number;
  // Slots skipped because they were older than the catch-up window, because the Target could not take them this round,
  // or because the day's cap was reached.
  readonly skippedStale?: number;
  readonly skippedBusy?: number;
  readonly skippedCapped?: number;
  // Active schedules whose due slot is more than three looks old: the look itself may have stopped.
  readonly overdue?: readonly string[];
  // Schedules whose fire threw: their slot stays pending, and the look still fires the rest.
  readonly failed?: number;
}

/** What one look needs: the core's two doors, the clock, the entry's own settings and the Thread a fire carries. */
export interface SweepDeps {
  readonly receive: Receive;
  // Where delivers go: the Source's own context, whose `deliver` hands a Trigger to one Ticket (C2).
  readonly context: Pick<SourceContext, "deliver" | "scheduled">;
  readonly clock: Clock;
  readonly entry: string;
  readonly timeZone: string;
  // The Thread the fire's Trigger carries: a real Thread a person can answer in.
  readonly threadKey: ThreadKey;
  readonly tickMs: number;
  readonly maxFiresPerTick: number;
  // Long-run policy: how old a slot may be before it is skipped, how many fires a day one schedule may make, and how many
  // failures in a row pause it.
  readonly catchUpWindowMs: number;
  readonly maxFiresPerDay: number;
  readonly maxConsecutiveFailures: number;
  readonly fireJournalSize: number;
  readonly endedRetentionDays: number;
  // How often a look with nothing to do still records its heartbeat.
  readonly heartbeatMs: number;
  readonly onEvent?: (event: ScheduleEvent) => void;
  // The last look this process made, for the clock check: a host whose wall clock jumped back must not fire.
  readonly state: { lastSweepAtMs?: number };
}

// One fire's outcome, in the schedule's own words.
type FireOutcome =
  | { readonly kind: "delivered" | "resumed" | "main" }
  | { readonly kind: "refused"; readonly why: RefusalWhy };

async function fire(deps: SweepDeps, item: ScheduleItem, nominalDueMs: number, missed: number, lateMs: number, nextDueMs: number | undefined): Promise<FireOutcome> {
  const sentence: FireSentence = { item, nominalDueMs, missed, lateMs, ...(nextDueMs === undefined ? {} : { nextDueMs }) };
  const trigger: Trigger = fireTrigger(sentence, { entry: deps.entry, threadKey: deps.threadKey, receivedAt: deps.clock.now(), timeZone: deps.timeZone });
  if (item.target.kind === "main") {
    await deps.receive(trigger);
    deps.context.scheduled?.(trigger.triggerId);
    return { kind: "main" };
  }
  const handed: SourceDelivery = await deps.context.deliver(item.target.ticketId, trigger);
  if (handed.kind === "refused") return { kind: "refused", why: handed.why };
  deps.context.scheduled?.(trigger.triggerId, item.target.ticketId);
  return { kind: handed.kind };
}

// A refusal the Ticket itself decided ends the schedule: nothing will be delivered to it again. The others (a busy
// Ticket, a full one, a closing Pivot) leave it running to try the next slot.
const ENDING_REFUSALS: Readonly<Record<string, EndReason>> = { stopped: "ticket-stopped", unknown_ticket: "unknown-ticket" };

// The local day a fire counts against, in the schedule's own zone: the cap resets at that zone's midnight.
const dayOf = (zone: string, at: number): string => {
  const parts = zonedParts(at, zone === "" ? "UTC" : zone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
};

async function notify(deps: SweepDeps, item: ScheduleItem, reason: EndReason): Promise<void> {
  try {
    await deps.receive(endNoticeTrigger(item, reason, { entry: deps.entry, threadKey: deps.threadKey, receivedAt: deps.clock.now(), timeZone: deps.timeZone }));
  } catch (error) {
    // A notice nobody took is no reason to keep a schedule that already ended from being recorded as ended.
    deps.onEvent?.({ type: "notice-failed", id: item.id, error });
  }
}

// The line that says a round was skipped and why: the next round keeps its normal rhythm, so a person who hears nothing
// at 08:00 is told why instead of wondering whether the schedule broke.
async function notifySkip(deps: SweepDeps, sentence: SkipSentence): Promise<void> {
  try {
    await deps.receive(skipNoticeTrigger(sentence, { entry: deps.entry, threadKey: deps.threadKey, receivedAt: deps.clock.now(), timeZone: deps.timeZone }));
  } catch (error) {
    deps.onEvent?.({ type: "notice-failed", id: sentence.item.id, error });
  }
}

/** One look at every schedule: fires what is due, in due order, at most `maxFiresPerTick` of them. */
export async function sweepDue(deps: SweepDeps, store: SourceContext["store"]): Promise<SweepSummary> {
  function storeFailure(error: unknown): SweepSummary["status"] {
    deps.onEvent?.({ type: "store-failed", error });
    return error instanceof ScheduleVersionError ? "version-mismatch" : "store-failed";
  }

  let state: ScheduleState;
  try {
    state = await readScheduleState(store);
  } catch (error) {
    return { status: storeFailure(error), due: 0, fired: 0 };
  }
  const now = deps.clock.now();
  const lastSweepAtMs = deps.state.lastSweepAtMs ?? state.lastSweepAtMs;
  if (lastSweepAtMs !== undefined && now < lastSweepAtMs) {
    // A clock that went backwards would make every past due look new again; the give-away is a monotonic heartbeat.
    deps.state.lastSweepAtMs = now;
    deps.onEvent?.({ type: "clock-back", now, lastSweepAtMs });
    return { status: "skipped-clock-back", due: 0, fired: 0 };
  }
  deps.state.lastSweepAtMs = now;

  const active = state.items.filter((item) => item.state === "active");
  const due = active
    .filter((item) => item.nextDueMs <= now)
    .sort((left, right) => left.nextDueMs - right.nextDueMs)
    .slice(0, Math.max(1, deps.maxFiresPerTick));
  if (due.length === 0) {
    // A quiet look writes nothing, except its heartbeat now and then: that is the only way an outside reader can tell a
    // schedule that never fires from a look that stopped looking.
    if (now - (state.lastSweepAtMs ?? Number.NEGATIVE_INFINITY) >= deps.heartbeatMs) {
      try {
        await commitScheduleState(store, (current) => ({ ...current, lastSweepAtMs: now }));
      } catch (error) {
        return { status: storeFailure(error), due: 0, fired: 0 };
      }
    }
    deps.onEvent?.({ type: "tick-done", active: active.length, due: 0, fired: 0 });
    return { status: "done", due: 0, fired: 0 };
  }

  const transitions: ScheduleItem[] = [];
  const endings: { readonly item: ScheduleItem; readonly reason: EndReason }[] = [];
  const skips: SkipSentence[] = [];
  let fired = 0;
  let failed = 0;
  let stale = 0;
  let busy = 0;
  let capped = 0;
  for (const item of due) {
    const slots = slotsDue(item.rule, item.zone, item.nextDueMs, now);
    if (slots === undefined) continue;
    const missed = Math.max(0, slots.count - 1);
    const lateMs = Math.max(0, now - slots.nominal);
    const oneShot = item.rule.kind === "once";
    // A rule with no slot left (a window that closed, a day set nothing matches) stops the schedule rather than keeping a
    // schedule that can never fire again.
    const nextDueMs = oneShot ? undefined : nextDueAfter(item.rule, item.zone, slots.nominal);

    // A slot older than the catch-up window is not fired: a host that was down for a month must not run a month of the
    // same job now, one fire after another. The age is measured from the slot the schedule was waiting for, not from the
    // newest slot it has reached: with a fixed rhythm the newest one is always at most one interval old. A one-shot that
    // old is over, and the person hears it once.
    const ageMs = now - item.nextDueMs;
    if (ageMs > deps.catchUpWindowMs) {
      deps.onEvent?.({ type: "skipped-stale", id: item.id, nominalDueMs: slots.nominal, ageMs });
      stale += 1;
      const expired: ScheduleItem = {
        ...item,
        skippedStale: (item.skippedStale ?? 0) + 1,
        updatedAt: now,
        ...(oneShot ? { state: "ended" as const, endReason: "expired" as const } : { nextDueMs: nextDueAfter(item.rule, item.zone, now) ?? item.nextDueMs }),
      };
      transitions.push(expired);
      if (oneShot) endings.push({ item: expired, reason: "expired" });
      continue;
    }

    // The day's cap: the slots after it wait for the zone's midnight rather than turning into a burst.
    const today = dayOf(item.zone, now);
    const perDay = item.maxFiresPerDay ?? deps.maxFiresPerDay;
    const countToday = item.firesToday?.day === today ? item.firesToday.count : 0;
    if (countToday >= perDay) {
      deps.onEvent?.({ type: "skipped-capped", id: item.id, firesToday: countToday });
      capped += 1;
      transitions.push({
        ...item,
        skippedCapped: (item.skippedCapped ?? 0) + 1,
        updatedAt: now,
        nextDueMs: nextDueAfter(item.rule, item.zone, now) ?? item.nextDueMs,
      });
      continue;
    }
    // Fire first: a commit that lands without a fire loses the slot, a fire that lands without a commit repeats it.
    let outcome: FireOutcome;
    try {
      outcome = await fire(deps, item, slots.nominal, missed, lateMs, nextDueMs);
    } catch (error) {
      // One schedule that cannot fire must not hold the others' slots: the failure is logged, this item keeps its due
      // time, and the rest of the look goes on.
      deps.onEvent?.({ type: "fire-failed", id: item.id, error });
      failed += 1;
      continue;
    }
    fired += 1;
    deps.onEvent?.({
      type: "fired",
      id: item.id,
      nominalDueMs: slots.nominal,
      kind: outcome.kind,
      ...(outcome.kind === "refused" ? { why: outcome.why } : {}),
      missed,
      lateMs,
    });
    // A repeated rule with no slot left cannot fire again: it ends with the reason, so nobody waits for a fire that is
    // never coming.
    const exhausted = !oneShot && nextDueMs === undefined ? ("expired" as const) : undefined;
    // A one-shot whose one round was refused has no other slot to try: it ends as undelivered rather than vanishing without
    // a word. A repeating rule keeps running, because the Target may take the next round.
    const endReason = outcome.kind === "refused" ? (ENDING_REFUSALS[outcome.why] ?? (oneShot ? ("undelivered" as const) : undefined)) : exhausted;
    const failures = outcome.kind === "refused" ? item.failures + 1 : 0;
    const autoPaused = failures >= deps.maxConsecutiveFailures;
    const journal = [
      ...(item.fires ?? []),
      { dueMs: slots.nominal, atMs: now, result: outcome.kind, ...(outcome.kind === "refused" ? { why: outcome.why } : {}), missed, lateMs },
    ].slice(-deps.fireJournalSize);
    const record: ScheduleItem = {
      ...item,
      lastDueMs: slots.nominal,
      lastFiredAtMs: now,
      lastResult: { atMs: now, kind: outcome.kind, ...(outcome.kind === "refused" ? { why: outcome.why } : {}), missed, lateMs },
      fires: journal,
      ...(outcome.kind === "refused" && endReason === undefined ? { skippedBusy: (item.skippedBusy ?? 0) + 1 } : {}),
      firesToday: { day: today, count: countToday + 1 },
      failures,
      updatedAt: now,
      ...(oneShot || endReason !== undefined
        ? { state: "ended" as const, ...(endReason === undefined ? {} : { endReason }) }
        : autoPaused
          ? { state: "paused" as const, pauseReason: "auto" as const }
          : { state: item.state, nextDueMs: nextDueMs ?? item.nextDueMs }),
    };
    transitions.push(record);
    if (endReason !== undefined) endings.push({ item: record, reason: endReason });
    if (outcome.kind === "refused" && endReason === undefined) {
      busy += 1;
      skips.push({
        item: record,
        nominalDueMs: slots.nominal,
        why: outcome.why,
        ...(autoPaused ? { paused: true as const } : nextDueMs === undefined ? {} : { nextDueMs }),
      });
    }
    if (autoPaused) deps.onEvent?.({ type: "paused-auto", id: item.id, failures });
  }

  let committed: ScheduleState;
  const superseded = new Set<string>();
  try {
    // One commit for the whole look, after every fire: the slots it stands for move together with the results, and the look
    // leaves its own heartbeat so a stopped look is visible from outside.
    committed = await commitScheduleState(store, (current) => {
      // Delivery yields to tools. An edit can share the sweep's millisecond timestamp.
      const kept = transitions.reduce((next, item) => {
        if (isDeepStrictEqual(scheduleOf(current, item.id), scheduleOf(state, item.id))) return withItem(next, item);
        superseded.add(item.id);
        return next;
      }, current);
      const oldest = now - deps.endedRetentionDays * 24 * 3_600_000;
      const items = kept.items.filter((item) => item.state !== "ended" || item.updatedAt >= oldest);
      if (items.length !== kept.items.length) deps.onEvent?.({ type: "pruned", count: kept.items.length - items.length });
      return { ...kept, lastSweepAtMs: now, items };
    });
  } catch (error) {
    return { status: storeFailure(error), due: due.length, fired, failed };
  }
  for (const ending of endings) {
    if (superseded.has(ending.item.id)) continue;
    deps.onEvent?.({ type: "ended", id: ending.item.id, reason: ending.reason });
    await notify(deps, ending.item, ending.reason);
  }
  for (const skip of skips) {
    if (superseded.has(skip.item.id)) continue;
    await notifySkip(deps, skip);
  }
  deps.onEvent?.({ type: "tick-done", active: active.length, due: due.length, fired });
  const overdue = committed.items.filter((item) => item.state === "active" && now - item.nextDueMs > 3 * deps.tickMs).map((item) => item.id);
  return { status: "done", due: due.length, fired, failed, skippedStale: stale, skippedBusy: busy, skippedCapped: capped, ...(overdue.length === 0 ? {} : { overdue }) };
}

/** The health entries one look leaves behind: what it did, and what the last fire was. */
export function healthOf(summary: SweepSummary, state: ScheduleState, now: number): readonly HealthEntry[] {
  if (summary.status === "version-mismatch") {
    return [{ key: "store", status: "down", detail: VERSION_MISMATCH, updatedAt: now }];
  }
  const active = state.items.filter((item) => item.state === "active").length;
  const paused = state.items.filter((item) => item.state === "paused").length;
  const overdue = summary.overdue ?? [];
  // Skipped rounds are counted per reason, not just per schedule: "no fire last Tuesday" is answerable from health alone.
  const sum = (field: "skippedStale" | "skippedBusy" | "skippedCapped"): number => state.items.reduce((total, item) => total + (item[field] ?? 0), 0);
  const skipped = [
    ["stale", sum("skippedStale")],
    ["busy", sum("skippedBusy")],
    ["capped", sum("skippedCapped")],
  ] as const;
  const skipText = skipped.some(([, count]) => count > 0) ? ` · skipped ${skipped.filter(([, count]) => count > 0).map(([reason, count]) => `${reason} ${count}`).join(" ")}` : "";
  const sweep: HealthEntry = {
    key: "sweep",
    status: summary.status === "done" && overdue.length === 0 ? "ok" : "degraded",
    detail: `${new Date(now).toISOString()} · active ${active} · due ${summary.due} · fired ${summary.fired} · paused ${paused}${skipText}${overdue.length === 0 ? "" : ` · overdue ${overdue.join(",")}`}`,
    updatedAt: now,
  };
  const last = state.items.reduce<ScheduleItem | undefined>((newest, item) => {
    if (item.lastResult === undefined) return newest;
    if (newest?.lastResult === undefined) return item;
    return item.lastResult.atMs > newest.lastResult.atMs ? item : newest;
  }, undefined);
  const result = last?.lastResult;
  // The newest round that did its work: what a person checks when a fire was refused, so health says when the schedule
  // last worked rather than only why it did not.
  const worked = state.items.reduce<ScheduleItem | undefined>((newest, item) => {
    if (item.lastResult === undefined || item.lastResult.kind === "refused") return newest;
    if (newest?.lastResult === undefined) return item;
    return item.lastResult.atMs > newest.lastResult.atMs ? item : newest;
  }, undefined);
  const lastWorked =
    worked?.lastResult === undefined ? "" : ` · last success ${wallClock(worked.lastResult.atMs, worked.zone)} ${worked.zone === "" ? "UTC" : worked.zone}`;
  const fire: HealthEntry =
    result === undefined
      ? { key: "fire", status: "ok", detail: "no fire yet", updatedAt: now }
      : {
          key: "fire",
          status: result.kind === "refused" ? "degraded" : "ok",
          detail: `${last?.id} ${new Date(result.atMs).toISOString()} ${result.kind}${result.why === undefined ? "" : `: ${result.why}`}${result.missed === 0 ? "" : ` (missed ${result.missed})`}${result.lateMs === 0 ? "" : `, late ${lateMinutes(result.lateMs)}m`}${result.kind === "refused" ? lastWorked : ""}`,
          updatedAt: now,
        };
  return [sweep, fire];
}
