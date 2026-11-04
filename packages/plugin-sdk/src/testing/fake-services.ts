import type { HostServices, MessengerRef } from "../definition.ts";
import { systemClock } from "../clock.ts";

export interface FakeHostServicesOptions {
  readonly instance?: string;
  readonly entryId?: string;
  readonly agentDir?: string;
  // Credential name -> secret. A name that is not listed rejects, as the host does for a name missing from the credential file.
  readonly credentials?: Readonly<Record<string, string>>;
  // Entry id -> messenger. An unlisted id throws, as the host does for an entry that is not a messenger.
  readonly messengers?: Readonly<Record<string, MessengerRef>>;
  readonly clock?: HostServices["clock"];
}

export function createFakeHostServices(options: FakeHostServicesOptions = {}): HostServices {
  const credentials = options.credentials ?? {};
  const messengers = options.messengers ?? {};
  return {
    instance: options.instance ?? "test",
    entryId: options.entryId ?? "entry",
    agentDir: options.agentDir ?? "/tmp/pivot-test-agent",
    clock: options.clock ?? systemClock,
    async credential(name) {
      const secret = credentials[name];
      if (secret === undefined) throw new Error(`no credential named "${name}"`);
      return secret;
    },
    messenger(entryId) {
      const messenger = messengers[entryId];
      if (messenger === undefined) throw new Error(`plugin entry "${entryId}" is not a messenger`);
      return messenger;
    },
  };
}
