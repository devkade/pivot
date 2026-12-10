// P2a end to end: the plan gate opens a Ticket from an approved card, the Executor reports ready, and the core judges
// the card's command criterion in the Ticket's working directory, recording the verdict for that Assignment.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { JsonObject } from "@earendil-works/pi-durable";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { startPivotHost } from "@pivot/host";
import { entryId, threadKey, verifyHmac, type WebhookAPI, type WebhookTrigger } from "@pivot/extension-api";
import { call, fauxModels, observedTelemetry, parseTrigger, say, scripted } from "../kit.ts";

const OPTIONS = { timeout: 30_000 };
const ENTRY = entryId("plan-e2e");
const SECRET = "plan-e2e-secret";
const sign = (body: string): string => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

// A route only this test needs: the outside world asks for one note, the route emits the Trigger.
function askWebhook(): WebhookAPI {
  return {
    kind: "webhook",
    routes: [
      {
        trust: "public",
        path: "/ask",
        methods: ["POST"],
        async handle(request) {
          const sender = verifyHmac(request.raw, request.headers["x-plan-e2e-signature"], SECRET);
          if (sender === undefined) return { status: 401, body: { error: "bad signature" } };
          await request.emit?.({
            triggerId: "plan-e2e-1",
            threadKeys: [threadKey("test:plan-e2e")],
            author: { id: "person" },
            text: "write the note",
            addressed: true,
            receivedAt: Date.now(),
            raw: {},
          } as WebhookTrigger);
          return { status: 202, verified: sender, body: { taken: true } };
        },
      },
    ],
  };
}

// A person's console call: loopback auth, no webhook signature.
function apiPost(port: number, path: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      // A person's write carries the console's Origin, which the door checks.
      { host: "127.0.0.1", port, path, method: "POST", headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, "content-type": "application/json" }, setHost: false },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

function post(port: number, path: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, path, method: "POST", headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", "x-plan-e2e-signature": sign(body) }, setHost: false },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

async function waitFor<T>(find: () => Promise<T | undefined>, label: string): Promise<T> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await find();
    if (value !== undefined) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("an unmet required criterion keeps the Ticket open and returns its reasons to the Executor", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-plan-e2e-unmet-"));
  const card = {
    title: "write the note",
    goal: "write the note",
    inputs: ["write the note"],
    deliverables: [{ path: ".", kind: "dir" }],
    stop: "the note is written",
    criteria: [{ id: "C1", statement: "the note exists", kind: "command", check: { cmd: ["sh", "-c", "test -f note.txt"] } }],
  };
  // Main plans a card whose one check fails in the Ticket's own directory; the Executor's ready Report must not complete it.
  let ref = "";
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) {
      ref = trigger.ref;
      return call("plan", card as unknown as JsonObject);
    }
    if (last.role === "toolResult") {
      const found = /^plan (plan-\S+)/.exec(last.text)?.[1];
      if (found !== undefined) return call("create_ticket", { triggerRef: ref, brief: "write the note", planId: found });
    }
    return say("done");
  });
  const exec = scripted((messages) => (messages.some((message) => message.role === "toolResult") ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    openStorage: async () => storage,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, askWebhook()]]),
    },
  });
  try {
    assert.equal(await post(host.serverPort!, "/webhooks/plan-e2e/ask", "{}"), 202);
    const core = host.current()!.core;
    const view = await waitFor(async () => {
      const page = await core.read({ kind: "tickets", limit: 25 });
      const ticketId = page.items[0]?.ticketId;
      if (ticketId === undefined) return undefined;
      const seen = await core.read({ kind: "ticket", ticketId });
      return seen?.planJudgements?.["1"]?.status === "done" ? seen : undefined;
    }, "the ready Report's judgement");
    assert.equal(view.stage, "open", "the unmet criterion kept the period open");
    assert.equal(view.outcome, undefined, "no result was recorded");
    assert.deepEqual(view.planJudgements?.["1"]?.results, { C1: { status: "unmet", detail: "exit 1, expected 0" } });
    // The Executor read the failure in the report tool's own result, not in a separate message.
    const told = await waitFor(async () => exec.calls.map((message) => message.text).find((text) => text.includes("report rejected")), "the rejection to reach the Executor");
    assert.match(told, /C1 \(the note exists\): exit 1, expected 0/);
    assert.match(told, /report ready again/);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a ready Report judges the card's command criterion and records the verdict for its Assignment", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-plan-e2e-"));
  // Main hands the ask over through the plan-first shim the kit installs; its card's C1 runs `true`, which passes in
  // the Ticket's own working directory.
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: trigger.body });
    return say("done");
  });
  const exec = scripted((messages) => (messages.some((message) => message.role === "toolResult") ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" })));
  const telemetry = observedTelemetry();
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    openStorage: async () => storage,
    telemetry,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, askWebhook()]]),
    },
  });
  try {
    assert.equal(await post(host.serverPort!, "/webhooks/plan-e2e/ask", "{}"), 202);
    const core = host.current()!.core;
    const judged = await waitFor(async () => {
      const page = await core.read({ kind: "tickets", limit: 25 });
      const ticketId = page.items[0]?.ticketId;
      if (ticketId === undefined) return undefined;
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.planJudgements?.["1"]?.status === "done" ? view : undefined;
    }, "the ready Report's judgement");
    assert.equal(judged.plan?.state, "approved");
    assert.deepEqual(judged.plan?.criteria.map((criterion) => [criterion.id, criterion.status]), [["C1", "met"]]);
    assert.deepEqual(judged.planJudgements?.["1"]?.results, { C1: { status: "met" } });
    assert.equal(judged.planJudgements?.["1"]?.rev, judged.plan?.rev);
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// The card the approval tests wait on: a standalone plan Main writes, which a person decides in the console.
const NOTE_CARD = {
  title: "write the note",
  goal: "write the note",
  inputs: ["write the note"],
  deliverables: [{ path: ".", kind: "dir" }],
  stop: "the note is written",
  criteria: [{ id: "C1", statement: "true passes", kind: "command", check: { cmd: ["true"] } }],
};

test("a console approval opens the Ticket without another person message", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-plan-e2e-approve-"));
  // Main writes the standalone plan, waits, and — woken by the decision — opens the Ticket with its planId.
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) return call("plan", NOTE_CARD);
    if (last.role === "toolResult") {
      const made = /^plan (plan-\S+) rev /.exec(last.text)?.[1];
      if (made !== undefined) return say("waiting for approval");
    }
    if (last.role === "user" && last.text.includes("approved this plan")) {
      // The approval carries the create_ticket arguments saved with the plan; nothing comes from this closure.
      const line = /saved with the plan: (\{.*\})/.exec(last.text)?.[1];
      if (line !== undefined) return call("create_ticket", JSON.parse(line) as JsonObject);
    }
    return say("done");
  });
  const exec = scripted(() => call("report", { state: "idle", text: "waiting" }));
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    planApproval: "on",
    openStorage: async () => storage,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, askWebhook()]]),
    },
  });
  try {
    assert.equal(await post(host.serverPort!, "/webhooks/plan-e2e/ask", "{}"), 202);
    const core = host.current()!.core;
    const proposed = await waitFor(async () => (await core.read({ kind: "plans" }))[0], "the proposed plan");
    assert.equal(proposed.state, "proposed");
    // The person's only action is the approval the console button sends; no message follows.
    assert.equal(await apiPost(host.serverPort!, "/api/plans/decision", JSON.stringify({ source: "plan", id: proposed.planId, rev: 1, decision: "approve" })), 200);
    const opened = await waitFor(async () => (await core.read({ kind: "tickets", limit: 25 })).items[0], "the Ticket to open from the approval");
    assert.ok(opened.ticketId !== "");
    assert.ok(main.calls.some((message) => message.text.includes("approved this plan")), "the decision woke Main");
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a console rejection tells Main and opens no Ticket", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-plan-e2e-reject-"));
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) return call("plan", NOTE_CARD);
    return say("done");
  });
  const exec = scripted(() => say("done"));
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    planApproval: "on",
    openStorage: async () => storage,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, askWebhook()]]),
    },
  });
  try {
    assert.equal(await post(host.serverPort!, "/webhooks/plan-e2e/ask", "{}"), 202);
    const core = host.current()!.core;
    const proposed = await waitFor(async () => (await core.read({ kind: "plans" }))[0], "the proposed plan");
    assert.equal(await apiPost(host.serverPort!, "/api/plans/decision", JSON.stringify({ source: "plan", id: proposed.planId, rev: 1, decision: "reject" })), 200);
    await waitFor(async () => (main.calls.some((message) => message.text.includes("rejected this plan")) ? true : undefined), "Main to hear the rejection");
    const page = await core.read({ kind: "tickets", limit: 25 });
    assert.equal(page.items.length, 0, "a rejected plan opens nothing");
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an Executor that keeps reporting ready exhausts the returns and reaches the Inbox", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-plan-e2e-cap-"));
  const card = {
    ...NOTE_CARD,
    criteria: [{ id: "C1", statement: "false fails", kind: "command", check: { cmd: ["false"] } }],
  };
  let ref = "";
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) {
      ref = trigger.ref;
      return call("plan", card);
    }
    if (last.role === "toolResult") {
      const made = /^plan (plan-\S+)/.exec(last.text)?.[1];
      if (made !== undefined) return call("create_ticket", { triggerRef: ref, brief: "write the note", planId: made });
    }
    return say("done");
  });
  // The Executor only ever reports ready; each rejection sends it back to report again.
  const exec = scripted((messages) => {
    const last = messages.at(-1)!;
    if (last.role !== "toolResult") return call("report", { state: "ready", text: "done", evidence: "checked" });
    if (last.text.includes("Inbox")) return say("done");
    if (last.text.includes("report rejected")) return call("report", { state: "ready", text: "done", evidence: "checked" });
    return say("done");
  });
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    openStorage: async () => storage,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, askWebhook()]]),
    },
  });
  try {
    assert.equal(await post(host.serverPort!, "/webhooks/plan-e2e/ask", "{}"), 202);
    const core = host.current()!.core;
    const blocked = await waitFor(async () => {
      const page = await core.read({ kind: "tickets", limit: 25 });
      const ticketId = page.items[0]?.ticketId;
      if (ticketId === undefined) return undefined;
      const seen = await core.read({ kind: "ticket", ticketId });
      return seen?.status === "blocked" ? seen : undefined;
    }, "the Inbox question after the returns");
    assert.equal(blocked.stage, "open");
    assert.equal(blocked.outcome, undefined, "no result was recorded");
    assert.match(blocked.questions[0]?.text ?? "", /C1 \(false fails\): exit 1, expected 0/);
    const told = exec.calls.map((message) => message.text).filter((text) => text.includes("report rejected"));
    assert.equal(told.length, 3, "two returns, then the escalation");
    assert.ok(told[2]?.includes("Inbox"), "the third rejection names the Inbox question");
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a required owner criterion holds the Ticket, and the console's confirm completes it", OPTIONS, async () => {
  const dir = await mkdtemp(join(tmpdir(), "pivot-plan-e2e-owner-"));
  const card = {
    ...NOTE_CARD,
    criteria: [
      { id: "C1", statement: "true passes", kind: "command" as const, check: { cmd: ["true"] } },
      { id: "C2", statement: "the console looks right", kind: "owner" as const, check: { evidence: "a screenshot of the console" } },
    ],
  };
  let ref = "";
  const main = scripted((messages) => {
    const last = messages.at(-1)!;
    const trigger = last.role === "user" ? parseTrigger(last.text) : undefined;
    if (trigger) {
      ref = trigger.ref;
      return call("plan", card as unknown as JsonObject);
    }
    if (last.role === "toolResult") {
      const made = /^plan (plan-\S+)/.exec(last.text)?.[1];
      if (made !== undefined) return call("create_ticket", { triggerRef: ref, brief: "write the note", planId: made });
    }
    return say("done");
  });
  const exec = scripted((messages) => {
    const last = messages.at(-1)!;
    return last.role === "toolResult" ? say("done") : call("report", { state: "ready", text: "done", evidence: "checked" });
  });
  const storage = new MemoryStorage();
  const { config: models } = fauxModels(main, exec);
  const host = await startPivotHost({
    ...models,
    openStorage: async () => storage,
    extensions: [],
    messengers: [],
    builtinExecutor: { workRoot: join(dir, "work"), agentHome: join(dir, "home") },
    server: {
      identity: { instance: "test-instance", home: "~", defaultHome: true },
      door: { kind: "loopback", port: 0 },
      webhooks: new Map([[ENTRY, askWebhook()]]),
    },
  });
  try {
    assert.equal(await post(host.serverPort!, "/webhooks/plan-e2e/ask", "{}"), 202);
    const core = host.current()!.core;
    const held = await waitFor(async () => {
      const page = await core.read({ kind: "tickets", limit: 25 });
      const ticketId = page.items[0]?.ticketId;
      if (ticketId === undefined) return undefined;
      const view = await core.read({ kind: "ticket", ticketId });
      return view?.questions.length ? view : undefined;
    }, "the owner question");
    assert.equal(held.status, "attention");
    assert.match(held.questions[0]!.text, /C2 확인 필요/);
    const pending = await core.read({ kind: "plans" });
    const entry = pending[0]?.awaiting?.[0];
    assert.equal(entry?.id, "C2");
    assert.equal(entry?.rev, held.plan!.rev);
    // The person's only action: the console's 확인, posted to the person route with the held attempt's identity.
    const answer = await apiPost(
      host.serverPort!,
      "/api/plans/criterion",
      JSON.stringify({ ticketId: held.ticketId, assignment: entry!.assignment, rev: entry!.rev, seq: entry!.seq, criterionId: "C2", decision: "confirm" }),
    );
    assert.equal(answer, 200);
    const completed = await waitFor(async () => {
      const view = await core.read({ kind: "ticket", ticketId: held.ticketId });
      return view?.status === "completed" ? view : undefined;
    }, "the completion the confirm recorded");
    assert.equal(completed.outcome?.state, "ready");
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
