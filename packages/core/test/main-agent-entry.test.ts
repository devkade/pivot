import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { obj } from "@earendil-works/pi-schema";
import { call, consoleTrigger, observedTelemetry, say, scripted, startPivot, withPivot } from "./kit.ts";
import { shield } from "./recovery-kit.ts";

const OPTIONS = { timeout: 30_000 };

function noteExtension(): { extension: ReturnType<typeof defineExtension>; calls: string[] } {
  const calls: string[] = [];
  const extension = defineExtension({
    name: "pivot.main.note",
    tools: [
      defineTool({
        name: "note",
        description: "Writes a note down",
        parameters: obj({}),
        execute: async () => {
          calls.push("note");
          return { output: [{ type: "text" as const, text: "noted" }] };
        },
      }),
    ],
  });
  return { extension, calls };
}

const mainThatNotes = () =>
  scripted((last, index) => (index === 0 ? call("note", {}) : say(last.role === "toolResult" ? `tool said ${last.text}` : "answered")));

// Durable applies `agent` only when it creates the conversation, so the root made by the first open is the one the
// second has to re-select: this is the reopen-with-a-changed-value test the repository's rules ask for.
test("a main-scoped agent entry added after the root exists reaches Main on the next open", OPTIONS, async () => {
  const note = noteExtension();
  const storage = shield(new MemoryStorage());
  const dir = mkdtempSync(join(tmpdir(), "pivot-main-agent-"));
  const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
  await withPivot({ main: mainThatNotes(), builtin, storage, telemetry: observedTelemetry(), messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "take a note"));
    await probe.mainIdle();
    assert.deepEqual(note.calls, [], "with no agent entry Main has the core's tools alone");
  });

  const second = await startPivot({ main: mainThatNotes(), mainAgent: note.extension, builtin, storage, telemetry: observedTelemetry(), messengerless: true });
  try {
    await second.core.receive(consoleTrigger("m2", "take another note"));
    await second.probe.mainIdle();
    assert.deepEqual(note.calls, ["note"], "the entry's tool is Main's now, on the root the first open created");
  } finally {
    await second.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The other direction, as a scope change from "both" to "executor" makes it: the root the first open created holds the
// entry's section, and the next open without it must take the section out of what Main is sent.
test("a main-scoped agent entry removed after the root exists leaves Main's prompt on the next open", OPTIONS, async () => {
  const MARK = "SKILLS-SECTION-MARK";
  const listing = defineExtension({ name: "pivot.main.listing", sections: [section("listing", () => MARK)] });
  // Each request's prompt sections as the model reads them: system messages in order, a later value (or null) replacing
  // an earlier one, so a section taken out after the root exists shows as gone even though its first message stays.
  const requests: Record<string, unknown>[] = [];
  const answering = () => {
    const main = scripted(() => say("answered"));
    const factory: typeof main.factory = (context, ...rest) => {
      const sections: Record<string, unknown> = {};
      for (const message of context.messages as readonly { role: string; sections?: Record<string, unknown> }[]) {
        if (message.role === "system") Object.assign(sections, message.sections);
      }
      requests.push(sections);
      return main.factory(context, ...rest);
    };
    return { ...main, factory };
  };
  const storage = shield(new MemoryStorage());
  const dir = mkdtempSync(join(tmpdir(), "pivot-main-agent-"));
  const builtin = { workRoot: join(dir, "work"), agentHome: join(dir, "home") };
  await withPivot({ main: answering(), mainAgent: listing, builtin, storage, telemetry: observedTelemetry(), messengerless: true }, async ({ core, probe }) => {
    await core.receive(consoleTrigger("m1", "hello"));
    await probe.mainIdle();
  });
  assert.ok(requests.length > 0 && requests.every((sections) => String(sections.listing).includes(MARK)), "with the entry, Main is sent its section");
  requests.length = 0;

  const second = await startPivot({ main: answering(), builtin, storage, telemetry: observedTelemetry(), messengerless: true });
  try {
    await second.core.receive(consoleTrigger("m2", "hello again"));
    await second.probe.mainIdle();
    assert.ok(requests.length > 0, "Main answered on the reopened root");
    for (const sections of requests) assert.equal(sections.listing ?? null, null, "without the entry, the section is gone from Main's prompt");
  } finally {
    await second.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
