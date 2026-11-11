export interface WatchdogConfig {
  readonly instance: string;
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
  readonly receiptPendingMs: number;
}

// Tunable policy only. `instance` and `timeZone` are deployment values and have no default there: the host supplies them.
export const DEFAULT_WATCHDOG_CONFIG: Omit<WatchdogConfig, "instance" | "timeZone"> = Object.freeze({
  tickMs: 60_000,
  maxNoticesPerTick: 5,
  watchStages: Object.freeze(["open"]),
  quietReportStates: Object.freeze(["blocked", "failed"]),
  stalledAfterMs: 1_800_000,
  healthKeySuffixes: Object.freeze(["/connection"]),
  connectionDownMs: 120_000,
  receiptPendingMs: 900_000,
});

const POSITIVE = ["tickMs", "maxNoticesPerTick", "stalledAfterMs", "connectionDownMs", "receiptPendingMs"] as const;

export function resolveConfig(partial: Partial<WatchdogConfig> = {}): WatchdogConfig {
  const config = { ...DEFAULT_WATCHDOG_CONFIG, timeZone: "UTC", ...partial } as WatchdogConfig;
  for (const field of POSITIVE) {
    const value = config[field];
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      throw new TypeError(`watchdog config ${field} must be a positive finite number`);
    }
  }
  if (typeof config.instance !== "string" || config.instance.length === 0 || config.instance.includes(":")) {
    throw new TypeError("watchdog config instance must be a non-empty string without ':'");
  }
  if (config.notifyThread !== undefined && (typeof config.notifyThread !== "string" || config.notifyThread.length === 0)) {
    throw new TypeError("watchdog config notifyThread must be a non-empty string when set");
  }
  return config;
}
