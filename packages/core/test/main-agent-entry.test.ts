import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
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
