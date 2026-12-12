import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import type { DocumentId, Storage, StorageWrite } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { imageRefOf, inputText, type ExecutorExtension, type ExecutorInput } from "@pivot/extension-api";
import { imageDimensions } from "@pivot/extension-api";
import { profileExecutor, shield } from "./recovery-kit.ts";
import { assignmentInput } from "../src/builtin-executor.ts";
import { SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { call, CONSOLE_SOURCE, consoleTrigger, ctx, observedTelemetry, say, scripted, startPivot, withPivot } from "./kit.ts";

const OPTIONS = { timeout: 60_000 };
// A real, decodable 32×24 red PNG, not just an image-shaped header.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAMElEQVR4nO3QwQ0AAAjCQHT/nXWEvvj1BoCkc+na8n48QCZCJkImQiZCJkImQvVED/HIAS9fNB1dAAAAAElFTkSuQmCC";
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
  const routingDocs = new Set<DocumentId>();
  const base = new MemoryStorage();
  const storage = new Proxy(base, {
    get(target, key) {
      if (key === "commit") return (batches: readonly (readonly StorageWrite[])[], receive: never, context: never) => {
        for (const write of batches.flat()) {
          if (write.type === "document.create" && ["pivot.trigger", "pivot.ticket-state"].includes(write.record.kind)) routingDocs.add(write.record.id);
          if ((write.type === "task" && write.value.kind === "pivot.ticket") || (write.type === "document.create" && routingDocs.has(write.record.id)) || (write.type === "document.change" && routingDocs.has(write.id))) values.push(write);
        }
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
      await telemetry.waitFor(async () => exec.contexts.some((messages) => messages.some((message) => message.role === "user" && words(message).includes("and this one"))), "the delivered Executor request");
      const follow = exec.contexts.flat().find((message) => message.role === "user" && words(message).includes("and this one"));
      assert.deepEqual(pictures(follow), [{ type: "image", data: PNG, mimeType: "image/png" }]);
      assert.ok(words(follow).includes("and this one"));
      assert.ok(words(follow).includes(`(1 image attached, ref ${ref})`), words(follow));
      // Attachment documents alone may carry bytes; task inputs, checkpoints and the delivery ledger must not.
      assert.equal(JSON.stringify(stored.values).includes(PNG), false, "routing state stores only refs");
      assert.ok(JSON.stringify(stored.values).includes(ref), "routing state keeps the image ref");
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a resumed Ticket receives only the new Trigger's images", OPTIONS, async () => {
  const next = { data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=", mimeType: "image/png" };
  const nextRef = imageRefOf(Buffer.from(next.data, "base64"));
  const executor = profileExecutor({ submit: true });
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), exec: scripted(() => call("report", { state: "idle", text: "waiting" })), executor: executor.extension, messengerless: true, telemetry }, async ({ core, probe }) => {
    await core.receive({ ...consoleTrigger("first", "first picture"), images: [image] });
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "first", brief: "inspect" });
    await executor.whenStarted(1);
    await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "idle", "the first image to be submitted");
    await core.report({ ticketId, state: "ready", text: "done" });
    await telemetry.waitFor(async () => (await probe.periods(ticketId))[0]?.status === "completed", "the first period to settle");
    await core.receive({ ...consoleTrigger("resume", "new picture"), images: [next, next] }, { deliverTo: ticketId });
    await executor.whenStarted(2);
    assert.equal(executor.starts[1]?.reason, "resume");
    assert.equal(executor.starts[1]?.images?.length, 2, "only the two images of the resuming message");
    assert.ok(executor.starts[1]?.brief.includes(`(2 images attached, ref ${nextRef}, ${nextRef})`));
    assert.deepEqual(executor.starts[1]?.images?.map((part) => part.data), [next.data, next.data]);
  });
});

test("a retry restores opening images when the earlier Assignment never submitted its brief", OPTIONS, async () => {
  const executor = profileExecutor({ submit: false });
  const telemetry = observedTelemetry();
  await withPivot({ main: scripted(() => say("ok")), executor: executor.extension, executors: { second: { ...executor.extension, name: "second-image-executor" } }, messengerless: true, telemetry }, async ({ core, probe }) => {
    await core.receive({ ...consoleTrigger("retry-image", "image"), images: [image] });
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "retry-image", brief: "inspect" });
    await executor.whenStarted(1);
    await core.report({ ticketId, state: "failed", text: "submission never happened" });
    await telemetry.waitFor(async () => (await probe.periods(ticketId))[0]?.status === "failed", "the failed period to settle");
    await core.retry({ ticketId });
    await executor.whenStarted(2);
    assert.deepEqual(executor.starts[1]?.images, [{ type: "image", data: PNG, mimeType: "image/png" }]);
    assert.equal(executor.starts[1]?.firstBrief, `inspect\n(1 image attached, ref ${ref})`);
    await core.report({ ticketId, state: "failed", text: "switch the Executor" });
    await telemetry.waitFor(async () => (await probe.periods(ticketId))[1]?.status === "failed", "the retry period to settle");
    await core.retry({ ticketId, executor: "second" });
    await executor.whenStarted(3);
    const switched = executor.starts[2];
    assert.ok(switched?.firstBrief);
    assert.ok(switched.brief.includes(switched.firstBrief), "a switching retry already includes the traced opening brief, so it is not repeated");
    assert.deepEqual(switched.images, [{ type: "image", data: PNG, mimeType: "image/png" }]);
  });
});

// Regression #531: period reason changes must not discard an unadmitted image Resume.
for (const admitted of [false, true]) {
  test(`retry of a failed image Resume ${admitted ? "does not replay admitted" : "restores unadmitted"} input`, OPTIONS, async () => {
    const executor = profileExecutor({ submit: admitted });
    const telemetry = observedTelemetry();
    const stored = records();
    await withPivot({ main: scripted(() => say("ok")), exec: scripted(() => call("report", { state: "idle", text: "waiting" })), executor: executor.extension, messengerless: true, telemetry, storage: stored.storage }, async ({ core, probe }) => {
      await core.receive(consoleTrigger("resume-retry-opening", "text only"));
      const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "resume-retry-opening", brief: "inspect" });
      await executor.whenStarted(1);
      if (admitted) await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "idle", "opening admission");
      await core.report({ ticketId, state: "ready", text: "done" });
      await telemetry.waitFor(async () => (await probe.periods(ticketId))[0]?.status === "completed", "opening completion");
      await core.receive({ ...consoleTrigger("resume-retry-image", "followup detail 7319"), images: [image] }, { deliverTo: ticketId });
      await executor.whenStarted(2);
      if (admitted) await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "idle", "Resume admission");
      await core.report({ ticketId, state: "failed", text: "Resume failed" });
      await telemetry.waitFor(async () => (await probe.periods(ticketId))[1]?.status === "failed", "failed Resume");
      await core.retry({ ticketId });
      await executor.whenStarted(3);
      assert.deepEqual(executor.starts[2]?.images, admitted ? undefined : [{ type: "image", data: PNG, mimeType: "image/png" }]);
      assert.equal(executor.starts[2]?.brief.includes("followup detail 7319"), !admitted, "replay the corresponding text only while the Resume is unadmitted");
      if (!admitted) {
        await core.report({ ticketId, state: "failed", text: "still not admitted" });
        await telemetry.waitFor(async () => (await probe.periods(ticketId))[2]?.status === "failed", "failed retry");
        await core.retry({ ticketId });
        await executor.whenStarted(4);
        const restored = executor.starts[3];
        assert.ok(restored?.images?.length);
        assert.ok(restored.brief.includes("followup detail 7319"));
        await executor.conversations[3]?.submit([{ type: "text", text: restored.brief }, ...restored.images], `assign:${restored.number}`);
        await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.status === "idle", "restored Resume admission");
        await core.report({ ticketId, state: "failed", text: "failed after admission" });
        await telemetry.waitFor(async () => (await probe.periods(ticketId))[3]?.status === "failed", "admitted retry failure");
        await core.retry({ ticketId });
        await executor.whenStarted(5);
        assert.equal(executor.starts[4]?.images, undefined, "an admitted Resume is not attached again");
        assert.equal(executor.starts[4]?.brief.includes("followup detail 7319"), false);
      }
      assert.equal(JSON.stringify(stored.values).includes(PNG), false, "retry routing state retains refs only");
    });
  });
}

test("a missing attachment survives reopen as text plus an explicit missing-document line", OPTIONS, async () => {
  const base = new MemoryStorage();
  const executor = profileExecutor({ submit: false });
  const config = { main: scripted(() => say("ok")), executor: executor.extension, messengerless: true, storage: shield(base) };
  const first = await startPivot(config);
  await first.core.receive({ ...consoleTrigger("missing", "keep these words"), images: [image] });
  await first.probe.mainIdle();
  await first.stop();
  const doc = await base.findDocument({ kind: "pivot.attachment", scope: { kind: "session" }, key: ref }, "current", ctx);
  assert.ok(doc);
  await base.commit([[{ type: "document.retire", id: doc.id }]], () => {}, ctx);
  await withPivot(config, async ({ core }) => {
    await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "missing", brief: "Keep my text." });
    await executor.whenStarted(1);
    assert.equal(executor.starts[0]?.images, undefined);
    assert.ok(executor.starts[0]?.brief.startsWith("Keep my text."));
    assert.ok(executor.starts[0]?.brief.includes(`(image unavailable, ref ${ref}: attachment document is missing; text only for this image)`));
  });
});

test("narrower limits fit start and live delivery against the lane's model, not a reconfigured default", OPTIONS, async () => {
  const executor = profileExecutor({ submit: false });
  const delivered: ExecutorInput[] = [];
  const extension: ExecutorExtension = { ...executor.extension, async deliver(ticketId, input, context, delivery) {
    delivered.push(input);
    await executor.extension.deliver(ticketId, input, context, delivery);
  } };
  await withPivot({ main: scripted(() => say("ok")), executor: extension, messengerless: true }, async ({ core, models, probe, pivot }) => {
    const provider = models.getProvider("faux-exec");
    assert.ok(provider);
    models.setProvider({ ...provider, getModels: () => provider.getModels().map((model) => model.id !== "exec-1" ? model : ({ ...model, inputLimits: { images: { resize: { maxWidth: 8, maxHeight: 8 } } } })) });
    await core.receive({ ...consoleTrigger("fit", "small model"), images: [image] });
    const { ticketId } = await core.createTicket({ source: CONSOLE_SOURCE, triggerId: "fit", brief: "Inspect." });
    await executor.whenStarted(1);
    const fitted = executor.starts[0]?.images?.[0];
    assert.ok(fitted);
    assert.equal(fitted.mimeType, "image/png");
    assert.deepEqual(imageDimensions(Buffer.from(fitted.data, "base64"), "image/png"), { width: 8, height: 6 });
    assert.ok(executor.starts[0]?.brief.includes(`image re-fitted to Executor model limits, ref ${ref}`));
    assert.equal((await probe.attachment(ref))?.data, PNG, "the original remains unchanged");
    await pivot.reconfigure({ executorModel: { provider: "faux-exec", modelId: "exec-2" } });
    await core.receive({ ...consoleTrigger("fit-live", "still a narrow lane"), images: [image] }, { deliverTo: ticketId });
    await executor.whenDelivered(1);
    const live = delivered[0];
    assert.ok(Array.isArray(live));
    const picture = live.find((part) => part.type === "image");
    assert.ok(picture?.type === "image");
    assert.deepEqual(imageDimensions(Buffer.from(picture.data, "base64"), "image/png"), { width: 8, height: 6 });
    assert.ok(inputText(live).includes("image re-fitted to Executor model limits"));
  });
});
