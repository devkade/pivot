// This extension's own tunables. What the host supplies — its clock, its time zone, its entry id and the notify
// messenger's home Thread — is never a setting here: an entry's id is its identity, and a zone is the deployment's.
/** The tunables this extension's settings schema owns: what a look costs and how often it happens. */
export interface ScheduleConfig {
  // The entry id this extension's Triggers carry as their source.
  readonly entry: string;
  // The zone a fire's times are rendered in, until an item carries its own.
  readonly timeZone: string;
  // Part of the look's context: `notify`'s home Thread, which is where a person can answer a fire.
  readonly notifyThread?: string;
  // How often the schedules are looked at. Well under the shortest interval a person can set (ten minutes).
  readonly tickMs: number;
  // Fires one look may make. The rest of the due slots wait for the next look, so one busy minute cannot flood an Executor.
  readonly maxFiresPerTick: number;
  // The shortest repeat a person may set. An interval under it is refused rather than accepted and slowed down.
  readonly minIntervalMs: number;
  // Schedules one entry may hold: the look's cost and the listing's length both grow with it.
  readonly maxSchedules: number;
  // What a person's brief (`brief`) and name may hold.
  readonly briefMaxChars: number;
  readonly nameMaxChars: number;
  // The furthest ahead a one-shot may be set, so a typo cannot make a fire a decade from now.
  readonly maxLeadDays: number;
  // A slot older than this is not fired: a host that was down for a month must not run a month of the same job now.
  readonly catchUpWindowMs: number;
  // Fires one schedule may make in one local day: a ten-minute schedule running all day is the worst case it allows.
  readonly maxFiresPerDay: number;
  // Consecutive failed fires after which a schedule pauses itself, so a broken target stops costing turns.
  readonly maxConsecutiveFailures: number;
  // Fires one schedule keeps as its own history, oldest dropped first.
  readonly fireJournalSize: number;
  // How long an ended schedule stays in the list, so a person can still ask what it was.
  readonly endedRetentionDays: number;
  // How often a look leaves its heartbeat in the store. A look with nothing due writes nothing until this passes, so a
  // quiet schedule does not commit every ten seconds, and a look that stopped is still visible from outside.
  readonly heartbeatMs: number;
}

/** The defaults, as the settings schema says them: the entry id, the zone and the notify Thread have none. */
export const DEFAULT_SCHEDULE_CONFIG: Omit<ScheduleConfig, "entry" | "timeZone"> = Object.freeze({
  tickMs: 10_000,
  maxFiresPerTick: 4,
  minIntervalMs: 600_000,
  maxSchedules: 32,
  briefMaxChars: 2000,
  nameMaxChars: 120,
  maxLeadDays: 366,
  catchUpWindowMs: 7 * 24 * 3_600_000,
  maxFiresPerDay: 144,
  maxConsecutiveFailures: 5,
  fireJournalSize: 20,
  endedRetentionDays: 30,
  heartbeatMs: 60_000,
});

const POSITIVE = [
  "tickMs",
  "maxFiresPerTick",
  "minIntervalMs",
  "maxSchedules",
  "briefMaxChars",
  "nameMaxChars",
  "maxLeadDays",
  "catchUpWindowMs",
  "maxFiresPerDay",
  "maxConsecutiveFailures",
  "fireJournalSize",
  "endedRetentionDays",
  "heartbeatMs",
] as const;

/** The config a deployment runs with: defaults, then this entry's own settings, checked. */
export function resolveScheduleConfig(partial: Partial<ScheduleConfig> = {}): ScheduleConfig {
  const config = { ...DEFAULT_SCHEDULE_CONFIG, timeZone: "UTC", entry: "", ...partial } as ScheduleConfig;
  for (const field of POSITIVE) {
    const value = config[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new TypeError(`schedule config ${field} must be a positive finite number`);
    }
  }
  if (typeof config.entry !== "string" || config.entry === "") throw new TypeError("schedule config entry must be a non-empty string");
  if (config.notifyThread !== undefined && (typeof config.notifyThread !== "string" || config.notifyThread === "")) {
    throw new TypeError("schedule config notifyThread must be a non-empty string when set");
  }
  return config;
}
