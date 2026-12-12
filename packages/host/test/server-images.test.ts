import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { IMAGE_REQUEST_MAX_BYTES, imageDimensions } from "@pivot/extension-api";
import { startPivotHost } from "../src/assemble.ts";
import { fauxModels, loopback, say, scripted, send } from "./kit.ts";

const TINY = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAEElEQVR4AQEFAPr/AP8AAP8FAAH/+lyI0QAAAABJRU5ErkJggg==";

class IntakeStorage extends MemoryStorage {
  attachments = 0;
  inputs: EntryRecord[] = [];
  override commit(...args: Parameters<MemoryStorage["commit"]>) {
    for (const write of args[0].flat()) {
      if (write.type === "document.create" && write.record.kind === "pivot.attachment") this.attachments++;
      if (write.type === "entry" && write.value.kind === "pivot.trigger") this.inputs.push(write.value);
    }
    return super.commit(...args);
  }
}

for (const enabled of [true, false]) test(`say image intake prepares before Main and refuses without writes (images=${enabled})`, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-image-intake-"));
  const main = scripted(() => say("ok"));
  const images = await createNodePhotonImages();
  const storage = new IntakeStorage();
  let liveLimits = DEFAULT_IMAGE_LIMITS;
  const host = await startPivotHost({
    ...fauxModels(main),
    openStorage: async () => storage,
    extensions: [], messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test", home: "~", defaultHome: true }, door: { kind: "loopback", port: 0 },
      ...(enabled ? { images } : {}),
      imageLimits: () => liveLimits,
    },
  });
  try {
    const port = host.serverPort!;
    const headers = loopback({ port }, { "content-type": "application/json", origin: `http://127.0.0.1:${port}` });
    const post = (path: string, body: unknown) => send(port, path, { method: "POST", headers, body: JSON.stringify(body) });
    const valid = await post("/api/say", { images: [{ data: TINY, mimeType: "image/jpeg" }, { data: TINY }], clientMessageId: "two-images" });
    assert.equal(valid.status, enabled ? 200 : 400, valid.text);
    if (enabled) {
      await main.whenCalls(1);
      const entries = (await host.current()!.core.entries({ conversation: "main", limit: 50 })).items;
      const trigger = entries.find((entry) => entry.kind === "trigger");
      assert.equal(trigger?.images?.length, 2);
      const image = trigger!.images![0]!;
      assert.deepEqual([image.width, image.height, image.mimeType], [200, 200, "image/png"]);
      const parts = storage.inputs[0]?.model?.filter((message) => message.role === "user").flatMap((message) => typeof message.content === "string" ? [] : message.content).filter((part) => part.type === "image");
      assert.equal(parts?.length, 2, "Main's durable entry contains both prepared images");
      assert.deepEqual(imageDimensions(Buffer.from(parts![0]!.data, "base64"), "image/png"), { width: 200, height: 200 });
    } else assert.match(valid.text, /images.*enabled/);
    const attachmentsBefore = storage.attachments;
    const before = await host.current()!.core.entries({ conversation: "main", limit: 50 });
    const requests = [
      [{ data: Buffer.alloc(8 * 1024 * 1024 + 1).toString("base64") }],
      [{ data: Buffer.from("<svg/>").toString("base64"), mimeType: "image/png" }],
      [{ data: TINY.slice(0, 40) }],
      [{ data: Buffer.alloc(9 * 1024 * 1024).toString("base64") }],
      [{ data: "not base64" }],
      Array.from({ length: 5 }, () => ({ data: TINY })),
      [{ data: TINY }, { data: "aW52YWxpZA==" }],
    ];
    for (const [index, input] of requests.entries()) {
      const refused = await post("/api/say", { images: input, clientMessageId: `refused-${index}` });
      assert.equal(refused.status, 400);
      assert.equal((refused.json() as { error: string }).error, "invalid_input");
    }
    const oversized = await send(port, "/api/say", { method: "POST", headers, body: " ".repeat(IMAGE_REQUEST_MAX_BYTES + 1) });
    assert.equal(oversized.status, 400);
    const other = await post("/api/deliver", { text: "x".repeat(110_000), ticketId: "T1", clientMessageId: "large-delivery" });
    assert.equal(other.status, 400, "only say gets the larger body cap");
    assert.match(other.text, /request body too large/);
    assert.equal(other.headers.connection, "close");
    assert.equal(storage.attachments, attachmentsBefore, "a refused batch stores no attachments, even when its first image was valid");
    const after = await host.current()!.core.entries({ conversation: "main", limit: 50 });
    assert.deepEqual(after.items.filter((entry) => entry.kind === "trigger"), before.items.filter((entry) => entry.kind === "trigger"));
    if (enabled) {
      const largerBody = await post("/api/say", { images: [{ data: TINY }], clientMessageId: "larger-body", padding: "x".repeat(200_000) });
      assert.equal(largerBody.status, 200, "say accepts bodies larger than BOUNDS.body");
      liveLimits = { ...DEFAULT_IMAGE_LIMITS, maxWidth: 199 };
      const narrowed = await post("/api/say", { images: [{ data: TINY }], clientMessageId: "live-narrower-model" });
      assert.equal(narrowed.status, 400, "the current model limits apply on the next intake, not the startup snapshot");
      assert.match(narrowed.text, /minimum short edge/);
      liveLimits = DEFAULT_IMAGE_LIMITS;
      const restored = await post("/api/say", { images: [{ data: TINY }], clientMessageId: "live-restored-model" });
      assert.equal(restored.status, 200);
    }
  } finally { await host.close(); await rm(dir, { recursive: true, force: true }); }
});

// #530: a retry carries the same id as the accepted message, so the recorded disposition answers it. Only a new id has
// to survive the settings in effect now.
test("an image message retried after its settings narrowed is still a duplicate, and a new id is still refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-image-retry-"));
  const main = scripted(() => say("ok"));
  const processor = await createNodePhotonImages();
  const storage = new IntakeStorage();
  let liveLimits = DEFAULT_IMAGE_LIMITS;
  const host = await startPivotHost({
    ...fauxModels(main),
    openStorage: async () => storage,
    extensions: [], messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test", home: "~", defaultHome: true }, door: { kind: "loopback", port: 0 },
      images: processor,
      imageLimits: () => liveLimits,
    },
  });
  try {
    const port = host.serverPort!;
    const headers = loopback({ port }, { "content-type": "application/json", origin: `http://127.0.0.1:${port}` });
    const post = (path: string, body: unknown) => send(port, path, { method: "POST", headers, body: JSON.stringify(body) });
    const triggers = async () => (await host.current()!.core.entries({ conversation: "main", limit: 50 })).items.filter((entry) => entry.kind === "trigger").length;
    const accepted = await post("/api/say", { text: "two hundred pixels", images: [{ data: TINY }], clientMessageId: "retried-as-accepted" });
    assert.equal(accepted.status, 200, accepted.text);
    await main.whenCalls(1);
    const stored = storage.attachments;
    const before = await triggers();
    // The stored message does not change with the limits, so nothing about it is prepared again.
    liveLimits = { ...DEFAULT_IMAGE_LIMITS, maxWidth: 199 };
    const retry = await post("/api/say", { text: "two hundred pixels", images: [{ data: TINY }], clientMessageId: "retried-as-accepted" });
    assert.equal(retry.status, 200, retry.text);
    assert.equal((retry.json() as { result: string }).result, "duplicate");
    assert.equal((retry.json() as { disposition: { kind: string } }).disposition.kind, "main-session", "the recorded disposition comes back with the duplicate");
    assert.equal(await triggers(), before, "the retry stores no second message");
    assert.equal(storage.attachments, stored, "the retry stores no second attachment");
    const fresh = await post("/api/say", { text: "two hundred pixels", images: [{ data: TINY }], clientMessageId: "new-under-narrowed" });
    assert.equal(fresh.status, 400, "a new message is held to the limits in effect now");
    assert.equal((fresh.json() as { error: string }).error, "invalid_input");
    assert.equal(main.calls.length, 1, "neither the retry nor the refusal starts a Main turn");
  } finally { await host.close(); await rm(dir, { recursive: true, force: true }); }
});
