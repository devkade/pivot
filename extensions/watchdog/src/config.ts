export interface WatchdogConfig {
  // The entry id this Watchdog's own Triggers carry as their source (02): identity, not a deployment name.
  readonly entry: string;
  // The zone notices show `since:` in; the host supplies it (config root `timeZone`). "UTC" keeps the old ISO text.
  readonly timeZone: string;
  readonly tickMs: number;
  readonly maxNoticesPerTick: number;
  readonly notifyThread?: string;
  readonly watchStages: readonly string[];
  readonly quietReportStates: readonly string[];
  readonly stalledAfterMs: number;
  readonly healthKeySuffixes: readonly string[];
  readonly connectionDownMs: number;
  // How long a Ticket's Start Thread may stay without a single message before it counts as never announced.
  readonly silentThreadMs: number;
}

// Tunable policy only. `entry` and `timeZone` come from the host: the entry id and the deployment's time zone have no
// default here.
export const DEFAULT_WATCHDOG_CONFIG: Omit<WatchdogConfig, "entry" | "timeZone"> = Object.freeze({
  tickMs: 60_000,
  maxNoticesPerTick: 5,
  watchStages: Object.freeze(["open"]),
  quietReportStates: Object.freeze(["blocked", "failed"]),
  stalledAfterMs: 1_800_000,
  healthKeySuffixes: Object.freeze(["/connection"]),
  connectionDownMs: 120_000,
  silentThreadMs: 900_000,
});

const POSITIVE = ["tickMs", "maxNoticesPerTick", "stalledAfterMs", "connectionDownMs", "silentThreadMs"] as const;

export function resolveConfig(partial: Partial<WatchdogConfig> = {}): WatchdogConfig {
  const config = { ...DEFAULT_WATCHDOG_CONFIG, timeZone: "UTC", ...partial } as WatchdogConfig;
  for (const field of POSITIVE) {
    const value = config[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new TypeError(`watchdog config ${field} must be a positive finite number`);
    }
  }
  if (typeof config.entry !== "string" || config.entry.length === 0) {
    throw new TypeError("watchdog config entry must be a non-empty string");
  }
  if (config.notifyThread !== undefined && (typeof config.notifyThread !== "string" || config.notifyThread.length === 0)) {
    throw new TypeError("watchdog config notifyThread must be a non-empty string when set");
  }
  return config;
}
