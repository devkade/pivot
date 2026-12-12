// The entry's settings schema and what `create` returns: a `trigger` Source over the core's store, with the notify
// messenger's home Thread as the one place a person can answer a fire.
import { int, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, threadKey, type HostServices, type TriggerAPI } from "@pivot/extension-api";
import { DEFAULT_SCHEDULE_CONFIG as DEFAULTS } from "./config.ts";
import { scheduleEventLogger } from "./log.ts";
import { createSchedule } from "./schedule.ts";

const positive = (description: string, fallback: number) => opt(int({ minimum: 1, description: `${description} Default ${fallback}.` }));

/** The settings schema: what a deployment may set, with the defaults and the meaning of each in its description. */
export const scheduleSettings = obj({
  notify: str({
    minLength: 1,
    description: "Entry id of the messenger whose home thread receives each fire, and the thread a person answers it in.",
  }),
  tickMs: positive("How often the stored schedules are looked at, in milliseconds.", DEFAULTS.tickMs),
  maxFiresPerTick: positive("Fires one look may make; the rest of the due slots wait for the next look.", DEFAULTS.maxFiresPerTick),
});

/** One entry's settings, as the schema validates them. */
export type ScheduleSettings = Static<typeof scheduleSettings>;

/** The Source this entry runs, built from its settings and the host's services. */
export function scheduleFromSettings(settings: ScheduleSettings, services: Pick<HostServices, "entryId" | "messenger" | "clock" | "timeZone">): TriggerAPI {
  const { notify, ...tunables } = settings;
  const notifyThread = services.messenger(notify).homeThread();
  return createSchedule({
    entry: services.entryId,
    clock: services.clock,
    timeZone: services.timeZone,
    config: tunables,
    notifyThread: threadKey(notifyThread),
    onEvent: scheduleEventLogger(),
  });
}

/** What the host loads for an entry of this package. */
export const pivotExtension = definePivotExtensionDefinition({
  settingsSchema: scheduleSettings,
  // A `trigger` entry and, from the row that adds its tools, an `agent` one: the same store, two surfaces.
  // `notify` naming something that is not a messenger is refused here: `services.messenger` throws for an unknown or a
  // non-messenger entry, so a wrong setting fails at startup rather than at the first fire.
  create: (settings, services) => ({ trigger: scheduleFromSettings(settings, services) }),
});
