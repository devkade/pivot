// #692, the 03:00 failure of 2026-12-14: the bug-batch schedule's fire reached Main, Main called `create_ticket` with the
// triggerRef its card showed, and the core answered `unknown_trigger`. A schedule's trigger id is `schedule:<id>:<ms>`,
// so the ref Main copied is `schedule:schedule:<id>:<ms>`: one entry id and a trigger id that begins with the entry's own
// name. Parsed at the first colon that is the right pair; read as a pre-03 `extension:instance:triggerId` it drops a
// segment and names a Trigger nobody received.
import assert from "node:assert/strict";
import { test } from "node:test";
import { entryId, threadKey, type Trigger, type TriggerAPI } from "@pivot/extension-api";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { call, parseTrigger, say, scripted, startPivot } from "./kit.ts";

const SCHEDULE = entryId("schedule");
const AUDIT = entryId("audit");

// The one fire of a schedule Source: a Trigger whose id names the schedule and the due slot, exactly as the schedule
// extension raises it.
const FIRE: Trigger = {
  source: { entry: SCHEDULE },
  triggerId: "schedule:s1:1765660000000",
  threadKeys: [threadKey("fake:home")],
  author: { id: "schedule", name: "Schedule" },
  addressed: true,
  receivedAt: 1_000,
  text: "[event schedule s1] schedule fired: bug batch\nbrief: run the bug batch and start a Ticket for each bug",
  raw: {},
};

function fireSource(): { readonly extension: TriggerAPI; fire(): Promise<void> } {
  let receive: ((trigger: Trigger) => Promise<void>) | undefined;
  return {
    extension: {
      name: SCHEDULE,
      async start(given) {
        receive = given;
        return { stop: async () => {} };
      },
    },
    async fire() {
      if (receive === undefined) throw new Error("the core never started the source");
      await receive(FIRE);
    },
  };
}

test("create_ticket from a schedule's fire resolves the ref its card showed to the message that was received", { timeout: 30_000 }, async () => {
  const source = fireSource();
  const main = scripted((last) => {
    if (last.role === "toolResult") return say("ok");
    const trigger = parseTrigger(last.text);
    if (trigger !== undefined && last.text.includes("[event schedule s1]")) {
      return call("create_ticket", { triggerRef: trigger.ref, brief: "fix the bug the batch found" });
    }
    return say("ok");
  });
  // The host names every entry id as itself in its identity map (compose.ts `identityMapOf`), so the first part of the ref
  // also resolves as a pre-03 package name; that map is what the tool reads.
  const pivot = await startPivot({
    main,
    executor: createFakeExecutor(),
    messengerless: true,
    sources: [source.extension],
    migrateIdentity: { schedule: "schedule" },
  });
  try {
    await source.fire();
    await pivot.probe.mainIdle();
    // What create_ticket answered, as Main read it in its next turn.
    const answered = main.conversations.at(-1)?.find((message) => message.role === "toolResult")?.text;
    assert.ok(answered?.startsWith("ticket "), `the card's own ref opens the Ticket: ${answered}`);
    const tickets = await pivot.core.read({ kind: "open-tickets" });
    assert.equal(tickets.length, 1, "the one fire opened exactly one Ticket");
    assert.equal(tickets[0]!.brief, "fix the bug the batch found");
  } finally {
    await pivot.stop();
  }
});

// The permission a Source gives its Triggers is the core's contract, not one extension's: a third, virtual Source named
// here that is not the schedule extension proves both readings of it.
test("create_ticket honours a Source's own permission to start Tickets", { timeout: 30_000 }, async () => {
  for (const [mayStart, expected] of [[false, "no_start_permission"], [true, "ticket "]] as const) {
    let receive: ((trigger: Trigger) => Promise<void>) | undefined;
    const source: TriggerAPI = {
      name: AUDIT,
      async start(given) {
        receive = given;
        return { stop: async () => {} };
      },
    };
    const main = scripted((last) => {
      if (last.role === "toolResult") return say("ok");
      const trigger = parseTrigger(last.text);
      if (trigger !== undefined && last.text.includes("[audit]")) return call("create_ticket", { triggerRef: trigger.ref, brief: "work from the audit" });
      return say("ok");
    });
    const pivot = await startPivot({ main, executor: createFakeExecutor(), messengerless: true, sources: [source] });
    try {
      await receive!({ ...FIRE, source: { entry: AUDIT }, triggerId: "audit-1", author: { id: "audit", name: "Audit" }, text: "[audit] check finished", mayStart });
      await pivot.probe.mainIdle();
      const answered = main.conversations.at(-1)?.find((message) => message.role === "toolResult")?.text ?? "";
      assert.ok(answered.startsWith(expected), `mayStart ${String(mayStart)}: ${answered}`);
      assert.equal((await pivot.core.read({ kind: "open-tickets" })).length, mayStart ? 1 : 0);
    } finally {
      await pivot.stop();
    }
  }
});
