import { entryId } from "../entry.ts";
import type { Assignment } from "../report.ts";
import { threadKey } from "../thread.ts";
import type { Trigger } from "../trigger.ts";

export function makeTrigger(overrides: Partial<Trigger> = {}): Trigger {
  return {
    source: { entry: entryId("fake-messenger") },
    triggerId: "msg-1",
    threadKeys: [threadKey("fake:channel")],
    author: { id: "person-1", name: "Person" },
    text: "hello",
    receivedAt: 0,
    addressed: true,
    raw: {},
    ...overrides,
  };
}

export function makeAssignment(overrides: Partial<Assignment> = {}): Assignment {
  return { ticketId: "ticket-1", reason: "start", number: 1, brief: "do the work", ...overrides };
}
