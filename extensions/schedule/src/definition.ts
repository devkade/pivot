// The entry's settings schema and what `create` returns: a `trigger` Source over the core's store, with the notify
// messenger's home Thread as the one place a person can answer a fire.
import { int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, threadKey, type HostServices, type TriggerAPI } from "@pivot/extension-api";
import { DEFAULT_SCHEDULE_CONFIG as DEFAULTS, resolveScheduleConfig } from "./config.ts";
import { scheduleEventLogger } from "./log.ts";
import { SCHEDULE_STORE_VERSION } from "./store.ts";
import { createSchedule } from "./schedule.ts";
import { scheduleTools, type ScheduleRuntime } from "./tools.ts";

const positive = (description: string, fallback: number) => opt(int({ minimum: 1, default: fallback, description: `${description} Default ${fallback}.` }));

/** The settings schema: what a deployment may set, with the defaults and the meaning of each in its description. */
export const scheduleSettings = obj({
  notify: str({
    minLength: 1,
    description: "Entry id of the messenger whose home thread receives each fire, and the thread a person answers it in.",
  }),
  tickMs: positive("How often the stored schedules are looked at, in milliseconds.", DEFAULTS.tickMs),
  maxFiresPerTick: positive("Fires one look may make; the rest of the due slots wait for the next look.", DEFAULTS.maxFiresPerTick),
  minIntervalMs: positive("The shortest repeat a person may set, in milliseconds. An interval under it is refused.", DEFAULTS.minIntervalMs),
  maxSchedules: positive("Schedules one entry may hold.", DEFAULTS.maxSchedules),
  briefMaxChars: positive("The most characters a schedule's brief may hold.", DEFAULTS.briefMaxChars),
  nameMaxChars: positive("The most characters a schedule's name may hold.", DEFAULTS.nameMaxChars),
  maxLeadDays: positive("The furthest ahead a one-shot may be set, in days.", DEFAULTS.maxLeadDays),
});

/** One entry's settings, as the schema validates them. */
export type ScheduleSettings = Static<typeof scheduleSettings>;

/** What both surfaces of this entry share: its identity, the host's clock and zone, its settings, and the store. */
export function scheduleRuntimeFromSettings(
  settings: ScheduleSettings,
  services: Pick<HostServices, "entryId" | "messenger" | "clock" | "timeZone">,
): ScheduleRuntime {
  const { notify, ...tunables } = settings;
  const notifyThread = services.messenger(notify).homeThread();
  return {
    entry: services.entryId,
    timeZone: services.timeZone,
    clock: services.clock,
    notifyThread: threadKey(notifyThread),
    config: resolveScheduleConfig({ entry: services.entryId, timeZone: services.timeZone, ...tunables }),
  };
}

/** The Source this entry runs, over a runtime its tools share. */
export function scheduleFromSettings(
  settings: ScheduleSettings,
  services: Pick<HostServices, "entryId" | "messenger" | "clock" | "timeZone">,
  runtime: ScheduleRuntime = scheduleRuntimeFromSettings(settings, services),
): TriggerAPI {
  return createSchedule({
    entry: runtime.entry,
    clock: runtime.clock,
    timeZone: runtime.timeZone,
    config: runtime.config,
    ...(runtime.notifyThread === undefined ? {} : { notifyThread: runtime.notifyThread }),
    onEvent: scheduleEventLogger(),
    // The tools write the same store this Source was given, so a schedule made in Main's conversation is one the look sees.
    onStart: (store) => {
      runtime.store = store;
    },
    onStop: () => {
      delete runtime.store;
    },
  });
}

/** What the host loads for an entry of this package. */
export const pivotExtension = definePivotExtensionDefinition({
  stateVersion: SCHEDULE_STORE_VERSION,
  settingsSchema: scheduleSettings,
  // A `trigger` entry and, from the row that adds its tools, an `agent` one: the same store, two surfaces.
  // `notify` naming something that is not a messenger is refused here: `services.messenger` throws for an unknown or a
  // non-messenger entry, so a wrong setting fails at startup rather than at the first fire.
  create: (settings, services) => {
    const runtime = scheduleRuntimeFromSettings(settings, services);
    return { trigger: scheduleFromSettings(settings, services, runtime), agent: scheduleTools(runtime) };
  },
});
