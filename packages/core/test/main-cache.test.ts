import assert from "node:assert/strict";
import { createFakeExecutor } from "@pivot/extension-api/testing";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai";
import type { Api } from "@earendil-works/pi-ai";
import { longCachePayload } from "../src/main-cache.ts";
import { call, consoleTrigger, parseTrigger, PLAIN_REPORT, quiesce, say, scripted, withPivot, workDirEnv } from "./kit.ts";
import type { Last, Scripted } from "./kit.ts";

const OPTIONS = { timeout: 30_000 };

const SHORT = { type: "ephemeral" };
const LONG = { type: "ephemeral", ttl: "1h" };

// The places pi-ai puts its marker on an Anthropic request: the system block, the newest message, the last tool. An earlier
// tool call whose own argument is named `cache_control` is history the model wrote, never a marker.
const payloadWith = (marker: object | undefined) => ({
  model: "claude-opus-5-5",
  system: [{ type: "text", text: "rules", ...(marker ? { cache_control: marker } : {}) }],
  messages: [
    { role: "user", content: [{ type: "text", text: "older" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "x", input: { cache_control: { type: "ephemeral" } } }] },
    { role: "user", content: [{ type: "text", text: "newest", ...(marker ? { cache_control: marker } : {}) }] },
  ],
  tools: [{ name: "a" }, { name: "b", ...(marker ? { cache_control: marker } : {}) }],
});

const modelOf = (api: string, compat?: object) => ({ api, provider: "anthropic", id: "claude-opus-5-5", ...(compat ? { compat } : {}) }) as unknown as Model<Api>;

test("every short Anthropic cache marker on a request becomes the one-hour marker, and nothing else changes", () => {
  const request = { model: modelOf("anthropic-messages"), payload: payloadWith(SHORT) };

  const result = longCachePayload(request);

  assert.deepEqual(result, { payload: payloadWith(LONG) });
  assert.deepEqual(request.payload, payloadWith(SHORT), "the payload pi-ai built is not edited in place");
});

test("a request with no marker, or a marker that already names its ttl, is left as it is", () => {
  assert.equal(longCachePayload({ model: modelOf("anthropic-messages"), payload: payloadWith(undefined) }), undefined, "cacheRetention none places no marker");
  assert.equal(longCachePayload({ model: modelOf("anthropic-messages"), payload: payloadWith(LONG) }), undefined);
  assert.equal(longCachePayload({ model: modelOf("anthropic-messages"), payload: payloadWith({ type: "ephemeral", ttl: "5m" }) }), undefined);

  // A five-minute tool marker before an implicit system marker: raising only the second would put 1h after 5m, which Anthropic rejects.
  const mixed = payloadWith(SHORT);
  mixed.tools[1] = { name: "b", cache_control: { type: "ephemeral", ttl: "5m" } };
  assert.equal(longCachePayload({ model: modelOf("anthropic-messages"), payload: mixed }), undefined);
});

test("another API's request is left as it is, and so is a model that says it has no long cache", () => {
  assert.equal(longCachePayload({ model: modelOf("openai-completions"), payload: payloadWith(SHORT) }), undefined);
  assert.equal(longCachePayload({ model: modelOf("anthropic-messages", { supportsLongCacheRetention: false }), payload: payloadWith(SHORT) }), undefined);
  assert.notEqual(longCachePayload({ model: modelOf("anthropic-messages", { supportsLongCacheRetention: true }), payload: payloadWith(SHORT) }), undefined);
});

// A model call that also hands Durable's `beforeProviderRequest` chain a payload, the way pi-ai's Anthropic provider does
// before it sends, and keeps what the chain made of it.
function asking(router: (last: Last) => AssistantMessage, seen: unknown[], payload: unknown = payloadWith(SHORT)): Scripted {
  const base = scripted(router);
  return {
    ...base,
    factory: async (context, options, ...rest) => {
      const changed = await options?.onPayload?.(payload, { api: "anthropic-messages" } as never);
      seen.push(changed ?? payload);
      return base.factory(context, options, ...rest);
    },
  };
}

async function inTempDir(body: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "pivot-main-cache-"));
  try {
    await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an empty failed tool result in Main history remains sendable without cache markers", OPTIONS, async () => {
  const failed = { type: "tool_result", tool_use_id: "a", is_error: true, content: "" };
  const success = { ...failed, tool_use_id: "b", is_error: false };
  const payload = { messages: [{ role: "user", content: [failed, success] }] };
  const seen: unknown[] = [];
  const main = asking(() => say("ok"), seen, payload);
  await withPivot({ main, executor: createFakeExecutor(), providerApi: "anthropic-messages", messengerless: true }, async (pivot) => {
    await pivot.core.receive(consoleTrigger("m1", "continue"));
    await quiesce(pivot);
  });
  assert.deepEqual(seen[0], { messages: [{ role: "user", content: [{ ...failed, content: "Tool failed without output." }, success] }] });
  assert.equal(failed.content, "");
});

test("Main's Anthropic requests ask for the one-hour cache and an Executor's keep the short one", OPTIONS, async () => {
  await inTempDir(async (dir) => {
    const mainSeen: unknown[] = [];
    const execSeen: unknown[] = [];
    const main = asking((last) => {
      if (last.role === "toolResult") return say("started");
      const trigger = parseTrigger(last.text);
      if (trigger) return call("create_ticket", { triggerRef: trigger.ref, brief: "write hello.txt containing hi" });
      const report = PLAIN_REPORT.exec(last.text);
      return say(report ? `The result: ${report[2]}` : "ok");
    }, mainSeen);
    const exec = asking(
      (_last) => call("report", { state: "ready", text: "done", evidence: "cat hello.txt printed hi" }),
      execSeen,
    );
    await withPivot(
      { main, exec, providerApi: "anthropic-messages", builtin: { workRoot: join(dir, "work"), agentHome: join(dir, "home") }, env: workDirEnv, messengerless: true },
      async (pivot) => {
        await pivot.core.receive(consoleTrigger("m1", "first job"));
        await quiesce(pivot);
      },
    );

    assert.ok(mainSeen.length >= 2, `Main was asked at least twice (${mainSeen.length})`);
    for (const payload of mainSeen) assert.deepEqual(payload, payloadWith(LONG));
    assert.ok(execSeen.length > 0, "the Executor was asked at least once");
    for (const payload of execSeen) assert.deepEqual(payload, payloadWith(SHORT));
  });
});
