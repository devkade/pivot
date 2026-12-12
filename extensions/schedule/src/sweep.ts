// One look at the schedules: which are due, what a fire did, and the one commit that records it. Firing comes first and
// the commit after it, so a crash in between repeats a due slot rather than skipping it, and the core's dedupe by
// (entry, triggerId) makes the repeat harmless.
import type { Clock, HealthEntry, Receive, SourceContext, SourceDelivery, ThreadKey, Trigger } from "@pivot/extension-api";
import { fireTrigger, lateMinutes, type FireSentence } from "./fire.ts";
import { endNoticeTrigger } from "./notice.ts";
import { nextDueAfter, slotsDue } from "./next-due.ts";
import { commitScheduleState, readScheduleState, withItem, type EndReason, type FireKind, type RefusalWhy, type ScheduleItem, type ScheduleState } from "./store.ts";

/** One thing that happened during a look, in the words the host log carries. */
export type ScheduleEvent =
  | { readonly type: "tick-done"; readonly active: number; readonly due: number; readonly fired: number }
  | { readonly type: "fired"; readonly id: string; readonly nominalDueMs: number; readonly kind: FireKind; readonly why?: RefusalWhy; readonly missed: number; readonly lateMs: number }
  | { readonly type: "ended"; readonly id: string; readonly reason: EndReason }
  | { readonly type: "clock-back"; readonly now: number; readonly lastSweepAtMs: number }
  | { readonly type: "store-failed"; readonly error: unknown }
  | { readonly type: "fire-failed"; readonly id: string; readonly error: unknown }
  | { readonly type: "notice-failed"; readonly id: string; readonly error: unknown };

/** What one look did, for a test and for the health board. */
export interface SweepSummary {
  readonly status: "done" | "skipped-clock-back" | "store-failed";
  readonly due: number;
  readonly fired: number;
  // Schedules whose fire threw: their slot stays pending, and the look still fires the rest.
  readonly failed?: number;
}

/** What one look needs: the core's two doors, the clock, the entry's own settings and the Thread a fire carries. */
export interface SweepDeps {
  readonly receive: Receive;
  // Where delivers go: the Source's own context, whose `deliver` hands a Trigger to one Ticket (C2).
  readonly context: Pick<SourceContext, "deliver">;
  readonly clock: Clock;
  readonly entry: string;
  readonly timeZone: string;
  // The Thread the fire's Trigger carries: a real Thread a person can answer in.
  readonly threadKey: ThreadKey;
  readonly maxFiresPerTick: number;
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
    return { kind: "main" };
  }
  const handed: SourceDelivery = await deps.context.deliver(item.target.ticketId, trigger);
  if (handed.kind === "refused") return { kind: "refused", why: handed.why };
  return { kind: handed.kind };
}

// A refusal the Ticket itself decided ends the schedule: nothing will be delivered to it again. The others (a busy
// Ticket, a full one, a closing Pivot) leave it running to try the next slot.
const ENDING_REFUSALS: Readonly<Record<string, EndReason>> = { stopped: "ticket-stopped", unknown_ticket: "unknown-ticket" };

async function notify(deps: SweepDeps, item: ScheduleItem, reason: EndReason): Promise<void> {
  try {
    await deps.receive(endNoticeTrigger(item, reason, { entry: deps.entry, threadKey: deps.threadKey, receivedAt: deps.clock.now(), timeZone: deps.timeZone }));
  } catch (error) {
    // A notice nobody took is no reason to keep a schedule that already ended from being recorded as ended.
    deps.onEvent?.({ type: "notice-failed", id: item.id, error });
  }
}

/** One look at every schedule: fires what is due, in due order, at most `maxFiresPerTick` of them. */
export async function sweepDue(deps: SweepDeps, store: SourceContext["store"]): Promise<SweepSummary> {
  let state: ScheduleState;
  try {
    state = await readScheduleState(store);
  } catch (error) {
    deps.onEvent?.({ type: "store-failed", error });
    return { status: "store-failed", due: 0, fired: 0 };
  }
  const now = deps.clock.now();
  const lastSweepAtMs = deps.state.lastSweepAtMs;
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
    deps.onEvent?.({ type: "tick-done", active: active.length, due: 0, fired: 0 });
    return { status: "done", due: 0, fired: 0 };
  }

  const transitions: ScheduleItem[] = [];
  const endings: { readonly item: ScheduleItem; readonly reason: EndReason }[] = [];
  let fired = 0;
  let failed = 0;
  for (const item of due) {
    const slots = slotsDue(item.rule, item.zone, item.nextDueMs, now);
    if (slots === undefined) continue;
    const missed = Math.max(0, slots.count - 1);
    const lateMs = Math.max(0, now - slots.nominal);
    const oneShot = item.rule.kind === "once";
    // A rule with no slot left (a window that closed, a day set nothing matches) stops the schedule rather than keeping a
    // schedule that can never fire again.
    const nextDueMs = oneShot ? undefined : nextDueAfter(item.rule, item.zone, slots.nominal);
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
    const endReason = outcome.kind === "refused" ? ENDING_REFUSALS[outcome.why] : exhausted;
    const record: ScheduleItem = {
      ...item,
      lastDueMs: slots.nominal,
      lastFiredAtMs: now,
      lastResult: { atMs: now, kind: outcome.kind, ...(outcome.kind === "refused" ? { why: outcome.why } : {}), missed, lateMs },
      failures: outcome.kind === "refused" ? item.failures + 1 : 0,
      updatedAt: now,
      ...(oneShot || endReason !== undefined
        ? { state: "ended" as const, ...(endReason === undefined ? {} : { endReason }) }
        : { state: item.state, nextDueMs: nextDueMs ?? item.nextDueMs }),
    };
    transitions.push(record);
    if (endReason !== undefined) endings.push({ item: record, reason: endReason });
  }

  try {
    // One commit for the whole look, after every fire: the slots it stands for move together with the results.
    await commitScheduleState(store, (current) => transitions.reduce((state, item) => withItem(state, item), current));
  } catch (error) {
    deps.onEvent?.({ type: "store-failed", error });
    return { status: "store-failed", due: due.length, fired, failed };
  }
  for (const ending of endings) {
    deps.onEvent?.({ type: "ended", id: ending.item.id, reason: ending.reason });
    await notify(deps, ending.item, ending.reason);
  }
  deps.onEvent?.({ type: "tick-done", active: active.length, due: due.length, fired });
  return { status: "done", due: due.length, fired, failed };
}

/** The health entries one look leaves behind: what it did, and what the last fire was. */
export function healthOf(summary: SweepSummary, state: ScheduleState, now: number): readonly HealthEntry[] {
  const active = state.items.filter((item) => item.state === "active").length;
  const paused = state.items.filter((item) => item.state === "paused").length;
  const sweep: HealthEntry = {
    key: "sweep",
    status: summary.status === "done" ? "ok" : "degraded",
    detail: `${new Date(now).toISOString()} · active ${active} · due ${summary.due} · fired ${summary.fired} · paused ${paused}`,
    updatedAt: now,
  };
  const last = state.items.reduce<ScheduleItem | undefined>((newest, item) => {
    if (item.lastResult === undefined) return newest;
    if (newest?.lastResult === undefined) return item;
    return item.lastResult.atMs > newest.lastResult.atMs ? item : newest;
  }, undefined);
  const result = last?.lastResult;
  const fire: HealthEntry =
    result === undefined
      ? { key: "fire", status: "ok", detail: "no fire yet", updatedAt: now }
      : {
          key: "fire",
          status: result.kind === "refused" ? "degraded" : "ok",
          detail: `${last?.id} ${new Date(result.atMs).toISOString()} ${result.kind}${result.why === undefined ? "" : `: ${result.why}`}${result.missed === 0 ? "" : ` (missed ${result.missed})`}${result.lateMs === 0 ? "" : `, late ${lateMinutes(result.lateMs)}m`}`,
          updatedAt: now,
        };
  return [sweep, fire];
}
