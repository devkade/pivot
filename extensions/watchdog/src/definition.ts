import { arr, int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type HostServices, type WatchdogFactory } from "@pivot/extension-api";
import { DEFAULT_WATCHDOG_CONFIG as DEFAULTS } from "./config.ts";
import { watchdogEventLogger } from "./log.ts";
import { createWatchdog } from "./watchdog.ts";

const positive = (description: string, fallback: number) =>
  opt(int({ minimum: 1, default: fallback, description: `${description} Default ${fallback}.` }));

export const watchdogSettings = obj({
  notify: str({ minLength: 1, description: "Entry id of the messenger whose home thread receives the Watchdog's notices." }),
  tickMs: positive("How often the Watchdog looks at Pivot, in milliseconds.", DEFAULTS.tickMs),
  maxNoticesPerTick: positive("Notices raised in one look at most.", DEFAULTS.maxNoticesPerTick),
  stalledAfterMs: positive("How long an open Ticket with no model/tool call, owned background job or other Executor activity and no Report may go before it counts as stalled.", DEFAULTS.stalledAfterMs),
  connectionDownMs: positive("How long a messenger connection may stay down before a notice.", DEFAULTS.connectionDownMs),
  silentThreadMs: positive("How long a Ticket's thread may stay without a single message before a notice.", DEFAULTS.silentThreadMs),
  watchStages: opt(arr(str(), { description: `Ticket stages the Watchdog watches. Default ${JSON.stringify(DEFAULTS.watchStages)}.` })),
  quietReportStates: opt(
    arr(str(), { description: `Report states that do not restart a stall clock. Default ${JSON.stringify(DEFAULTS.quietReportStates)}.` }),
  ),
  healthKeySuffixes: opt(
    arr(str(), { description: `Health entries whose key ends like this count as a connection. Default ${JSON.stringify(DEFAULTS.healthKeySuffixes)}.` }),
  ),
});

export type WatchdogSettings = Static<typeof watchdogSettings>;

export function watchdogFromSettings(settings: WatchdogSettings, services: Pick<HostServices, "entryId" | "messenger" | "clock" | "timeZone">): WatchdogFactory {
  const { notify, ...tunables } = settings;
  const notifyThread = services.messenger(notify).homeThread();
  return (reader) =>
    createWatchdog({
      reader,
      clock: services.clock,
      config: { ...tunables, entry: services.entryId, timeZone: services.timeZone, notifyThread },
      onEvent: watchdogEventLogger(),
    });
}

export const pivotExtension = definePivotExtensionDefinition({
  settingsSchema: watchdogSettings,
  // Transitional key (structure 01 answer 6): carries today's Watchdog unchanged until issue 14 deletes this
  // package and moves its detection rules into the outside Watchdog (.scratch/watchdog/spec.md).
  create: (settings, services) => ({ watchdog: watchdogFromSettings(settings, services) }),
});
