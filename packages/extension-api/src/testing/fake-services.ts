import type { HostServices, MessengerRef } from "../definition.ts";
import { systemClock } from "../clock.ts";
import { entryId as makeEntryId } from "../entry.ts";

export interface FakeHostServicesOptions {
  readonly instance?: string;
  readonly timeZone?: string;
  readonly entryId?: string;
  readonly agentDir?: string;
  readonly agentHome?: string;
  readonly skillsDir?: string;
  readonly pnpmStoreDir?: string;
  // Entry id -> messenger. An unlisted id throws, as the host does for an entry that is not a messenger.
  readonly messengers?: Readonly<Record<string, MessengerRef>>;
  // Stands in for any messenger an entry names, so a package whose `create` asks for its own `notify` entry (the watchdog,
  // the schedule) can be built without naming each id. A listed id still wins.
  readonly anyMessenger?: MessengerRef;
  readonly clock?: HostServices["clock"];
  readonly images?: HostServices["images"];
}

export function createFakeHostServices(options: FakeHostServicesOptions = {}): HostServices {
  const messengers = options.messengers ?? {};
  return {
    instance: options.instance ?? "test",
    timeZone: options.timeZone ?? "UTC",
    entryId: makeEntryId(options.entryId ?? "entry"),
    agentDir: options.agentDir ?? "/tmp/pivot-test-agent",
    agentHome: options.agentHome ?? `${options.agentDir ?? "/tmp/pivot-test-agent"}/home`,
    skillsDir: options.skillsDir ?? `${options.agentDir ?? "/tmp/pivot-test-agent"}/home/skills`,
    ...(options.pnpmStoreDir === undefined ? {} : { pnpmStoreDir: options.pnpmStoreDir }),
    clock: options.clock ?? systemClock,
    ...(options.images === undefined ? {} : { images: options.images }),
    messenger(entryId) {
      const messenger = messengers[entryId] ?? options.anyMessenger;
      if (messenger === undefined) throw new Error(`extension entry "${entryId}" is not a messenger`);
      return messenger;
    },
  };
}
