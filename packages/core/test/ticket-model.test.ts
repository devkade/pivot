import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createProvider } from "@earendil-works/pi-ai/models";
import { createFauxCore } from "@earendil-works/pi-ai/providers/faux";
import { candidateLines } from "../src/candidates.ts";
import { parseCandidates } from "./follow-format.ts";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { CoreError } from "../src/index.ts";
import { ticketIdOf } from "../src/ids.ts";
import { formatTicket } from "../src/view-text.ts";
import { execForFollowUps, periodsSettled } from "./follow-kit.ts";
import { call, workDirEnv, CONSOLE_SOURCE as SOURCE, consoleTrigger, deferred, observedTelemetry, parseTrigger, say, scripted, startPivot, withPivot } from "./kit.ts";
import { profileExecutor, shield, TEST_OPTIONS } from "./recovery-kit.ts";

const MODEL = { provider: "faux-exec", model: "exec-2" };
const quietMain = () => scripted(() => say("ok"));

// #452: a model choice must be actionable, not merely accepted and displayed.
test("an Executor that manages its own model refuses a Ticket model rather than ignoring it", TEST_OPTIONS, async () => {
  const executor = createFakeExecutor();
  await withPivot({ main: quietMain(), executor }, async ({ core, messenger }) => {
    await core.receive(consoleTrigger("external", "use exec-2"));
    await assert.rejects(core.createTicket({ source: SOURCE, triggerId: "external", brief: "work", model: MODEL }), /manages its own model/);
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, "external", 0) }), undefined);
    assert.equal(messenger.openedThreads.length, 0);
    assert.deepEqual(executor.started, []);
  });
});

test("#452: retry refuses an incompatible Executor switch and keeps the model on a supported switch", TEST_OPTIONS, async () => {
  const alpha = profileExecutor({ submit: true });
  const beta = profileExecutor({ submit: true });
  const external = createFakeExecutor();
  const telemetry = observedTelemetry();
  const hold = deferred();
  const exec = scripted(async (_last, index) => {
    if (index === 0) return call("report", { state: "failed", text: "try again" });
    await hold.promise;
    return call("report", { state: "ready", text: "done" });
  });
  await withPivot({ main: quietMain(), exec, executors: { alpha: { ...alpha.extension, name: "model-alpha" }, beta: { ...beta.extension, name: "model-beta" }, external }, defaultExecutor: "alpha", telemetry }, async (pivot) => {
    try {
      await pivot.core.receive(consoleTrigger("retry-model", "use exec-2"));
      const { ticketId } = await pivot.core.createTicket({ source: SOURCE, triggerId: "retry-model", brief: "work", model: MODEL });
      await telemetry.waitFor(periodsSettled(pivot, ticketId, 1), "the failed period to seal");
      await assert.rejects(pivot.core.retry({ ticketId, executor: "external" }), (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /manages its own model/.test(error.message));
      assert.equal((await pivot.core.read({ kind: "ticket", ticketId }))?.assignments, 1, "refusal creates no new period");
      assert.deepEqual(external.started, []);
      assert.equal((await pivot.core.retry({ ticketId, executor: "beta" })).result, "retried");
      await beta.whenStarted(1);
      assert.deepEqual((await pivot.core.read({ kind: "agent", conversation: { ticketId } }))?.model, MODEL, "the new Executor conversation, not the first period's sealed lane");
      assert.deepEqual((await pivot.core.read({ kind: "ticket", ticketId }))?.model, MODEL);
    } finally {
      hold.resolve();
    }
  });
});

test("a known model without credentials is refused before creating a Ticket", TEST_OPTIONS, async () => {
  await withPivot({ main: quietMain(), executor: profileExecutor({ submit: false }).extension }, async ({ core, models, messenger }) => {
    const faux = createFauxCore({ provider: "no-auth", models: [{ id: "known" }] });
    models.setProvider(createProvider({ id: "no-auth", models: faux.models, auth: { apiKey: { name: "Missing key", resolve: async () => undefined } }, api: { stream: faux.stream, streamSimple: faux.streamSimple } }));
    await core.receive(consoleTrigger("no-auth", "use known"));
    await assert.rejects(core.createTicket({ source: SOURCE, triggerId: "no-auth", brief: "work", model: { provider: "no-auth", model: "known" } }), /invalid_input:.*credential|model provider.*no credential/);
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, "no-auth", 0) }), undefined);
    assert.equal(messenger.openedThreads.length, 0);
  });
});

test("the built-in Executor uses the requested model instead of its own configured override", TEST_OPTIONS, async () => {
  const telemetry = observedTelemetry();
  const requested: string[] = [];
  const base = execForFollowUps();
  const exec = { ...base, factory: (...args: Parameters<typeof base.factory>) => { requested.push(`${args[3].provider}/${args[3].id}`); return base.factory(...args); } };
  const dir = await mkdtemp(join(tmpdir(), "pivot-ticket-model-"));
  try {
    await withPivot({ main: quietMain(), exec, builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home"), model: { provider: "faux-exec", modelId: "exec-1" } }, env: workDirEnv, telemetry, messengerless: true }, async ({ core }) => {
      await core.receive(consoleTrigger("builtin-model", "use exec-2"));
      const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: "builtin-model", brief: "work", model: MODEL });
      await telemetry.waitFor(async () => (await core.read({ kind: "ticket", ticketId }))?.outcome !== undefined, "the built-in Executor's report");
      assert.deepEqual(requested, ["faux-exec/exec-2"], "the provider request uses the override");
      const repeated = await core.createTicket({ source: SOURCE, triggerId: "builtin-model", brief: "work", model: { provider: "missing", model: "ignored-on-repeat" } });
      assert.equal(repeated.created, false, "a replay keeps the original Ticket's choice");
      assert.deepEqual((await core.read({ kind: "ticket", ticketId }))?.model, MODEL);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("candidate cards show the requested model and leave default cards byte-for-byte unchanged", () => {
  const card = { ticketId: "t", displayId: "work-t", vias: ["start-thread" as const], stage: "open" as const, title: "Work", delivery: "continue" as const, status: "working" as const, questions: [], at: 1 };
  const before = ["candidate tickets (found by the router; nothing is connected automatically):", '- ticket work-t (open) "Work"', "  via: start-thread", "  delivery: continue"];
  assert.deepEqual(candidateLines([card], { canAttach: true }), before);
  const chosen = candidateLines([{ ...card, model: { provider: MODEL.provider, modelId: MODEL.model } }], { canAttach: true });
  assert.deepEqual(chosen, [...before.slice(0, 3), "  model: faux-exec/exec-2", before[3]]);
  assert.equal(parseCandidates(chosen.join("\n")).cards[0]?.ticketId, "work-t");
});

test("without a Ticket model the Executor's session settings are unchanged", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const hold = deferred();
  await withPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension }, async ({ core, probe }) => {
    try {
      await core.receive(consoleTrigger("default", "work"));
      const { ticketId } = await core.createTicket({ source: SOURCE, triggerId: "default", brief: "work" });
      await executor.whenStarted(1);
      assert.deepEqual(await core.read({ kind: "agent", conversation: { ticketId } }), { model: { provider: "faux-exec", model: "exec-1" }, thinkingLevel: "medium" });
      assert.equal((await probe.executorSettings(ticketId)).model, "faux-exec/exec-1");
      const view = await core.read({ kind: "ticket", ticketId });
      assert.ok(view);
      assert.doesNotMatch(formatTicket(view, 0), /\nmodel:/, "no new text when the option is omitted");
    } finally {
      hold.resolve();
    }
  });
});

test("create_ticket passes the person's model to the Executor session and Ticket detail", TEST_OPTIONS, async () => {
  const executor = profileExecutor({ submit: true });
  const hold = deferred();
  const main = scripted((last) => {
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "work", model: MODEL }) : say("ok");
  });
  await withPivot({ main, exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension }, async ({ core, probe }) => {
    try {
      await core.receive(consoleTrigger("chosen", "use exec-2"));
      await executor.whenStarted(1);
      const ticketId = ticketIdOf(SOURCE, "chosen", 0);
      assert.equal((await probe.executorSettings(ticketId)).model, "faux-exec/exec-2");
      const view = await core.read({ kind: "ticket", ticketId });
      assert.ok(view);
      assert.match(formatTicket(view, 0), /\nmodel: faux-exec\/exec-2/);
      assert.deepEqual((await core.read({ kind: "tickets" })).items.find((item) => item.ticketId === ticketId)?.model, MODEL);
      assert.equal((await core.read({ kind: "agent", conversation: "main" }))?.model?.model, "main-1");
    } finally {
      hold.resolve();
    }
  });
});

test("createTicket refuses unknown or malformed models before making a Ticket or opening a thread", TEST_OPTIONS, async () => {
  await withPivot({ main: quietMain(), executor: profileExecutor({ submit: false }).extension }, async ({ core, messenger }) => {
    await core.receive(consoleTrigger("bad", "work"));
    for (const model of [{ provider: "unknown", model: "nope" }, { provider: "faux-exec", model: "nope" }, { provider: "", model: "exec-2" }, null, "faux-exec/exec-2"]) {
      await assert.rejects(core.createTicket({ source: SOURCE, triggerId: "bad", brief: "work", ...{ model: model as never } }), (error: unknown) => error instanceof CoreError && error.code === "invalid_input" && /model/.test(error.message));
      assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, "bad", 0) }), undefined);
      assert.equal(messenger.openedThreads.length, 0);
    }
  });
});

test("an invalid model is a clear create_ticket tool error and creates no Ticket", TEST_OPTIONS, async () => {
  const result = deferred<string>();
  const main = scripted((last) => {
    if (last.role === "toolResult") { result.resolve(last.text); return say("ok"); }
    const trigger = parseTrigger(last.text);
    return trigger ? call("create_ticket", { triggerRef: trigger.ref, brief: "work", model: { provider: "faux-exec", model: "missing" } }) : say("ok");
  });
  await withPivot({ main, executor: profileExecutor({ submit: false }).extension }, async ({ core, messenger }) => {
    await core.receive(consoleTrigger("bad-tool", "use missing"));
    assert.match(await result.promise, /^invalid_input: .*model/);
    assert.equal(await core.read({ kind: "ticket", ticketId: ticketIdOf(SOURCE, "bad-tool", 0) }), undefined);
    assert.equal(messenger.openedThreads.length, 0);
  });
});

test("reopen with a changed Executor default and resume keep the Ticket's requested model", TEST_OPTIONS, async () => {
  const storage = shield(new MemoryStorage());
  const telemetry = observedTelemetry();
  const executor = profileExecutor({ submit: true });
  const first = await startPivot({ main: quietMain(), exec: execForFollowUps(), executor: executor.extension, storage, telemetry });
  let ticketId: string;
  try {
    await first.core.receive(consoleTrigger("resume", "use exec-2"));
    ({ ticketId } = await first.core.createTicket({ source: SOURCE, triggerId: "resume", brief: "work", ...{ model: MODEL } }));
    await telemetry.waitFor(periodsSettled(first, ticketId, 1), "the first period to seal");
  } finally {
    await first.stop();
  }
  const hold = deferred();
  const second = await startPivot({ main: quietMain(), exec: execForFollowUps({ gates: { 0: hold.promise } }), executor: executor.extension, executorModel: { provider: "faux-main", modelId: "main-2" }, storage, telemetry });
  try {
    const resumed = await second.core.receive(consoleTrigger("resume-again", "carry on"), { deliverTo: ticketId });
    assert.equal(resumed.delivery, "resumed");
    await telemetry.waitFor(async () => (await second.core.read({ kind: "agent", conversation: { ticketId } }))?.model !== undefined, "the resumed model to configure");
    assert.equal((await second.probe.executorSettings(ticketId)).model, "faux-exec/exec-2");
    const view = await second.core.read({ kind: "ticket", ticketId });
    assert.ok(view);
    assert.match(formatTicket(view, 0), /\nmodel: faux-exec\/exec-2/);
  } finally {
    hold.resolve();
    await second.stop();
  }
});
