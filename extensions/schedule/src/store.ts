// The store's value and its pure operations: what a schedule is, and how one changes. The core writes it (C1), and every
// rule about when a schedule fires lives next door (`next-due.ts`), so this file is only the shape and the transitions.
import type { ExtensionStateValue, ExtensionStore } from "@pivot/extension-api";

/** The key this extension's state lives under, in its own entry's store. */
export const SCHEDULE_STORE_KEY = "schedules";

/** The schedule schema inside the core store's independently versioned document. */
export const SCHEDULE_STORE_VERSION = 1;

/** The explanation shared by store health and tool refusals. */
export const VERSION_MISMATCH = "the stored schedule data is newer than this Pivot build";

/** Distinguishes a newer schema from a storage failure that a retry could resolve. */
export class ScheduleVersionError extends Error {
  override name = "version-mismatch";
}

/** The part of a day an interval rule is allowed to fire in, by local weekday and minutes from midnight. */
export type ScheduleWindow = {
  // Local weekdays (0 = Sunday … 6 = Saturday).
  readonly days: readonly number[];
  // Minutes since local midnight, `from` included and `to` excluded.
  readonly fromMin: number;
  readonly toMin: number;
};

/** When a schedule fires. Every rule is arithmetic on a wall clock the item's zone names. */
export type ScheduleRule =
  // Once, at an instant. Firing ends the schedule.
  | { readonly kind: "once"; readonly atMs: number }
  // Every `everyMs` from a fixed anchor (when it was created), so a late fire never shifts the rhythm. A window keeps it
  // to part of a day: outside it the slots wait for the window to open.
  | { readonly kind: "interval"; readonly everyMs: number; readonly anchorMs: number; readonly window?: ScheduleWindow }
  // A wall-clock reading on a set of local weekdays: "every weekday at 08:00". Its slots are calendar arithmetic in the
  // item's zone, so a month of them is not a division.
  | { readonly kind: "wall"; readonly days: readonly number[]; readonly hour: number; readonly minute: number };

/** Who works when a schedule fires: one Ticket, or Main. */
export type ScheduleTarget = { readonly kind: "ticket"; readonly ticketId: string } | { readonly kind: "main" };

/** How a fire ended, as the person reads it later. */
export type FireKind = "delivered" | "resumed" | "main" | "refused";

/** Why a fire was refused, in the core's words. */
export type RefusalWhy = "stopped" | "unknown_ticket" | "too_many" | "unavailable" | "attention";

/** The outcome of the most recent fire: what happened, how late it was, and what it stood in for. */
export type LastResult = {
  readonly atMs: number;
  readonly kind: FireKind;
  readonly why?: RefusalWhy;
  // Due slots the fire stands in for besides the one it reports (a host that was down for several of them).
  readonly missed: number;
  readonly lateMs: number;
};

/** Why a schedule will not fire again. */
export type EndReason = "cancelled" | "ticket-stopped" | "unknown-ticket" | "until" | "undelivered" | "expired";

/** One schedule the person set: its rule, its brief, where it fires and what happened last. */
export type ScheduleItem = {
  readonly id: string;
  readonly name: string;
  // What the person asked for, in their own words: the audit trail, and where `brief` came from.
  readonly request: string;
  readonly rule: ScheduleRule;
  // The zone the rule's wall clock was read in when it was made. A deployment's zone change never moves a stored schedule.
  readonly zone: string;
  readonly brief: string;
  readonly target: ScheduleTarget;
  // The person's standing permission for a fire of this schedule to start Tickets (`create_ticket`): set only when the
  // brief they gave names work that starts them. Absent: a fire only wakes Main or the one Ticket it targets.
  readonly mayStart?: true;
  readonly state: "active" | "paused" | "ended";
  // Who paused it: the person, or the extension after repeated failures.
  readonly pauseReason?: "person" | "auto";
  readonly endReason?: EndReason;
  // The next due slot, in epoch milliseconds. Meaningless once ended.
  readonly nextDueMs: number;
  // The due slot of the last fire: it is the fire's identity, so a restart repeats it rather than skipping it.
  readonly lastDueMs?: number;
  readonly lastFiredAtMs?: number;
  readonly lastResult?: LastResult;
  // Whether the one line that tells the person the schedule ended has been sent.
  readonly endNoticed?: boolean;
  // A cap this schedule sets for itself, lower than the entry's: how many fires one local day may hold.
  readonly maxFiresPerDay?: number;
  // Consecutive failed fires: at the limit the schedule pauses itself, and one success sets it back to zero.
  readonly failures: number;
  // Fires made today in the schedule's zone, and which local day that is.
  readonly firesToday?: { readonly day: string; readonly count: number };
  // The newest fires this schedule keeps for "why did it not come last Tuesday": oldest dropped first.
  readonly fires?: readonly FireRecord[];
  // Slots that passed outside the catch-up window, slots skipped because the target could not take them, and slots
  // skipped because the day's cap was reached: counts, not fires. Absent on an item made before this row kept them,
  // read as zero.
  readonly skippedStale?: number;
  readonly skippedBusy?: number;
  readonly skippedCapped?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
};

/** Every schedule of one entry, as its store holds them. */
/** One fire as the schedule's own history keeps it. */
export type FireRecord = {
  readonly dueMs: number;
  readonly atMs: number;
  readonly result: FireKind;
  readonly why?: RefusalWhy;
  readonly missed: number;
  readonly lateMs: number;
};

/** Every schedule of one entry, with its id counter and the look's heartbeat, as its store holds them. */
export type ScheduleState = {
  readonly version: number;
  // When the last look ran, so a schedule that stopped looking can be seen from outside (health) and a wall clock that
  // jumped backwards is caught even across a restart.
  readonly lastSweepAtMs?: number;
  // The id counter: "s1", "s2", …
  readonly seq: number;
  readonly items: readonly ScheduleItem[];
};

/** A schedule nobody made yet: the seed a first read returns. */
export function emptyScheduleState(): ScheduleState {
  return { version: SCHEDULE_STORE_VERSION, seq: 0, items: [] };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function daysOf(value: unknown): readonly number[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  if (!value.every((day) => typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6)) return undefined;
  return [...new Set(value as number[])].sort((left, right) => left - right);
}

function windowOf(value: unknown): ScheduleWindow | undefined {
  if (!isObject(value)) return undefined;
  const days = daysOf(value.days);
  const { fromMin, toMin } = value;
  if (days === undefined || typeof fromMin !== "number" || typeof toMin !== "number") return undefined;
  if (!Number.isInteger(fromMin) || !Number.isInteger(toMin) || fromMin < 0 || toMin > 1440 || fromMin >= toMin) return undefined;
  return { days, fromMin, toMin };
}

function ruleOf(value: unknown): ScheduleRule | undefined {
  if (!isObject(value)) return undefined;
  if (value.kind === "once" && typeof value.atMs === "number" && Number.isFinite(value.atMs)) return { kind: "once", atMs: value.atMs };
  if (value.kind === "interval" && typeof value.everyMs === "number" && Number.isFinite(value.everyMs) && typeof value.anchorMs === "number") {
    const window = windowOf(value.window);
    return { kind: "interval", everyMs: value.everyMs, anchorMs: value.anchorMs, ...(window === undefined ? {} : { window }) };
  }
  if (value.kind === "wall") {
    const days = daysOf(value.days);
    const { hour, minute } = value;
    if (days !== undefined && typeof hour === "number" && typeof minute === "number" && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { kind: "wall", days, hour, minute };
    }
  }
  return undefined;
}

function targetOf(value: unknown): ScheduleTarget | undefined {
  if (!isObject(value)) return undefined;
  if (value.kind === "ticket" && typeof value.ticketId === "string" && value.ticketId !== "") return { kind: "ticket", ticketId: value.ticketId };
  if (value.kind === "main") return { kind: "main" };
  return undefined;
}

function lastResultOf(value: unknown): LastResult | undefined {
  if (!isObject(value)) return undefined;
  const kind = value.kind;
  if (kind !== "delivered" && kind !== "resumed" && kind !== "main" && kind !== "refused") return undefined;
  const why = value.why;
  return {
    atMs: typeof value.atMs === "number" ? value.atMs : 0,
    kind,
    ...(why === "stopped" || why === "unknown_ticket" || why === "too_many" || why === "unavailable" || why === "attention" ? { why } : {}),
    missed: typeof value.missed === "number" ? value.missed : 0,
    lateMs: typeof value.lateMs === "number" ? value.lateMs : 0,
  };
}

function firesTodayOf(value: unknown): { day: string; count: number } | undefined {
  if (!isObject(value) || typeof value.day !== "string" || typeof value.count !== "number") return undefined;
  return { day: value.day, count: value.count };
}

function firesOf(value: unknown): readonly FireRecord[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const records: FireRecord[] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const result = entry.result;
    if (result !== "delivered" && result !== "resumed" && result !== "main" && result !== "refused") continue;
    const why = entry.why;
    records.push({
      dueMs: typeof entry.dueMs === "number" ? entry.dueMs : 0,
      atMs: typeof entry.atMs === "number" ? entry.atMs : 0,
      result,
      ...(why === "stopped" || why === "unknown_ticket" || why === "too_many" || why === "unavailable" || why === "attention" ? { why } : {}),
      missed: typeof entry.missed === "number" ? entry.missed : 0,
      lateMs: typeof entry.lateMs === "number" ? entry.lateMs : 0,
    });
  }
  return records;
}

// An item as this version reads it. A field this version does not know is dropped, and a field it knows but the value
// lacks takes its default, so a stored item from an older minor version reads without a migration step.
function itemOf(value: unknown): ScheduleItem | undefined {
  if (!isObject(value)) return undefined;
  const rule = ruleOf(value.rule);
  const target = targetOf(value.target);
  const id = value.id;
  const state = value.state;
  if (rule === undefined || target === undefined || typeof id !== "string" || id === "") return undefined;
  if (state !== "active" && state !== "paused" && state !== "ended") return undefined;
  const endReason = value.endReason;
  return {
    id,
    name: typeof value.name === "string" ? value.name : id,
    request: typeof value.request === "string" ? value.request : "",
    rule,
    zone: typeof value.zone === "string" ? value.zone : "UTC",
    brief: typeof value.brief === "string" ? value.brief : "",
    target,
    ...(value.mayStart === true ? { mayStart: true } : {}),
    state,
    ...(value.pauseReason === "person" || value.pauseReason === "auto" ? { pauseReason: value.pauseReason } : {}),
    ...(endReason === "cancelled" || endReason === "ticket-stopped" || endReason === "unknown-ticket" || endReason === "until" || endReason === "undelivered" || endReason === "expired"
      ? { endReason }
      : {}),
    nextDueMs: typeof value.nextDueMs === "number" ? value.nextDueMs : 0,
    ...(typeof value.lastDueMs === "number" ? { lastDueMs: value.lastDueMs } : {}),
    ...(typeof value.lastFiredAtMs === "number" ? { lastFiredAtMs: value.lastFiredAtMs } : {}),
    ...(lastResultOf(value.lastResult) === undefined ? {} : { lastResult: lastResultOf(value.lastResult) }),
    ...(value.endNoticed === true ? { endNoticed: true } : {}),
    ...(typeof value.maxFiresPerDay === "number" ? { maxFiresPerDay: value.maxFiresPerDay } : {}),
    failures: typeof value.failures === "number" ? value.failures : 0,
    ...(firesTodayOf(value.firesToday) === undefined ? {} : { firesToday: firesTodayOf(value.firesToday) }),
    ...(firesOf(value.fires) === undefined ? {} : { fires: firesOf(value.fires) }),
    ...(typeof value.skippedStale === "number" ? { skippedStale: value.skippedStale } : {}),
    ...(typeof value.skippedBusy === "number" ? { skippedBusy: value.skippedBusy } : {}),
    ...(typeof value.skippedCapped === "number" ? { skippedCapped: value.skippedCapped } : {}),
    createdAt: typeof value.createdAt === "number" ? value.createdAt : 0,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
  };
}

/** Check the raw value both on read and inside the atomic update, before normalizing any fields. */
export function parseScheduleState(value: ExtensionStateValue | undefined): ScheduleState {
  if (value === undefined) return emptyScheduleState();
  if (typeof value.version === "number" && value.version > SCHEDULE_STORE_VERSION) throw new ScheduleVersionError(VERSION_MISMATCH);
  const seq = typeof value.seq === "number" ? value.seq : 0;
  const lastSweepAtMs = typeof value.lastSweepAtMs === "number" ? value.lastSweepAtMs : undefined;
  const items = Array.isArray(value.items) ? value.items.flatMap((item) => (itemOf(item) === undefined ? [] : [itemOf(item) as ScheduleItem])) : [];
  return { version: SCHEDULE_STORE_VERSION, seq, ...(lastSweepAtMs === undefined ? {} : { lastSweepAtMs }), items };
}

/** The entry's stored schedules, or the empty state when nothing was ever committed. */
export async function readScheduleState(store: ExtensionStore): Promise<ScheduleState> {
  return parseScheduleState(await store.read(SCHEDULE_STORE_KEY));
}

/** One commit that replaces the entry's schedules, in the same value every reader sees. */
export async function commitScheduleState(store: ExtensionStore, update: (current: ScheduleState) => ScheduleState): Promise<ScheduleState> {
  const written = await store.commit(SCHEDULE_STORE_KEY, (current) => {
    const next = update(parseScheduleState(current));
    return {
      version: SCHEDULE_STORE_VERSION,
      seq: next.seq,
      ...(next.lastSweepAtMs === undefined ? {} : { lastSweepAtMs: next.lastSweepAtMs }),
      items: next.items.map((item) => ({ ...item })),
    } as ExtensionStateValue;
  });
  return parseScheduleState(written);
}

/** One schedule by id, or undefined. */
export function scheduleOf(state: ScheduleState, id: string): ScheduleItem | undefined {
  return state.items.find((item) => item.id === id);
}

/** The state with one item replaced (or added), leaving the others as they are. */
export function withItem(state: ScheduleState, item: ScheduleItem): ScheduleState {
  const items = state.items.some((existing) => existing.id === item.id)
    ? state.items.map((existing) => (existing.id === item.id ? item : existing))
    : [...state.items, item];
  return { ...state, items };
}
