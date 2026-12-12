import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import type { Storage, StorageWrite } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { imageRefOf } from "@pivot/extension-api";
import { assignmentInput } from "../src/builtin-executor.ts";
import { SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, observedTelemetry, say, scripted, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };
// A real, decodable red pixel, not just an image-shaped header.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=";
const image = { data: PNG, mimeType: "image/png" };
const ref = imageRefOf(Buffer.from(PNG, "base64"));
const pictures = (message: Message | undefined) => Array.isArray(message?.content) ? message.content.filter((part) => part.type === "image") : [];
const words = (message: Message | undefined): string => typeof message?.content === "string" ? message.content : (message?.content ?? []).flatMap((part) => part.type === "text" ? [part.text] : []).join("");

function watching() {
  const contexts: Message[][] = [];
  const base = scripted(() => call("report", { state: "idle", text: "waiting for more" }));
  return {
    contexts,
    script: { ...base, factory: async (...args: Parameters<typeof base.factory>) => { contexts.push([...args[0].messages]); return base.factory(...args); } },
  };
}

function records() {
  const values: unknown[] = [];
  const base = new MemoryStorage();
  const storage = new Proxy(base, {
    get(target, key) {
      if (key === "commit") return (batches: readonly (readonly StorageWrite[])[], receive: never, context: never) => {
        for (const write of batches.flat()) if (write.type !== "entry") values.push(write);
        return target.commit(batches as never, receive, context);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as Storage;
  return { storage, values };
}

test("image-free Assignment stays byte-identical", () => {
  const assignment = { ticketId: "t1", number: 1, reason: "start" as const, brief: "Inspect the input." };
  assert.equal(assignmentInput(assignment, false), `Inspect the input.\n\n${SELF_CHECK_TEXT}`);
});

test("a Ticket automatically sees its Trigger image, and deliverTo carries another image without routing to Main", OPTIONS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-handoff-"));
  const exec = watching();
  const telemetry = observedTelemetry();
  const stored = records();
  try {
    await withPivot({ main: scripted(() => say("ok")), exec: exec.script, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, messengerless: true, telemetry, storage: stored.storage }, async ({ core, probe }) => {
      await core.receive({ ...consoleTrigger("first", "inspect the picture"), images: [image] });
      const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "first", brief: "Describe the image." });
      await telemetry.waitFor(async () => exec.contexts.length > 0, "the first Executor request");
      const first = exec.contexts[0]?.find((message) => message.role === "user");
      assert.deepEqual(pictures(first), [{ type: "image", data: PNG, mimeType: "image/png" }]);
      assert.ok(words(first).includes(`(1 image attached, ref ${ref})`), words(first));
      await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "idle", "the Executor idle report");
      await probe.mainIdle();
      const result = await core.receive({ ...consoleTrigger("next", "and this one"), images: [image] }, { deliverTo: ticketId });
      assert.equal(result.delivery, "delivered");
      await telemetry.waitFor(async () => exec.contexts.length > 1, "the delivered Executor request");
      const follow = exec.contexts[1]?.filter((message) => message.role === "user").at(-1);
      assert.deepEqual(pictures(follow), [{ type: "image", data: PNG, mimeType: "image/png" }]);
      assert.ok(words(follow).includes("and this one"));
      assert.ok(words(follow).includes(`(1 image attached, ref ${ref})`), words(follow));
      // Attachment documents alone may carry bytes; task inputs, checkpoints and the delivery ledger must not.
      const routing = stored.values.filter((value) => !JSON.stringify(value).includes("pivot.attachment"));
      assert.equal(JSON.stringify(routing).includes(PNG), false, "routing state stores only refs");
      assert.ok(JSON.stringify(routing).includes(ref), "routing state keeps the image ref");
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
