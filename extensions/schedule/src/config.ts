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
}

/** The defaults, as the settings schema says them: the entry id, the zone and the notify Thread have none. */
export const DEFAULT_SCHEDULE_CONFIG: Omit<ScheduleConfig, "entry" | "timeZone"> = Object.freeze({
  tickMs: 10_000,
  maxFiresPerTick: 4,
});

const POSITIVE = ["tickMs", "maxFiresPerTick"] as const;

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
