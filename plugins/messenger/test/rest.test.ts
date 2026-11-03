import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDiscordRest, DISCORD_API, DiscordHttpError } from "../src/rest.ts";
import { DiscordGoneError } from "../src/transport.ts";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function stub(responses: { status: number; body?: unknown }[]) {
  const calls: Call[] = [];
  const fetchStub = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers: init?.headers as Record<string, string>,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const next = responses.shift() ?? { status: 200, body: {} };
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), { status: next.status });
  }) as typeof fetch;
  const rest = createDiscordRest({ getToken: async () => "tok", fetch: fetchStub });
  return { rest, calls };
}

describe("discord REST helpers", () => {
  it("sends a message with nonce and enforce_nonce", async () => {
    const { rest, calls } = stub([{ status: 200, body: { id: "m1" } }]);
    assert.deepEqual(await rest.sendMessage("c1", "hi", "n1"), { id: "m1" });
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/c1/messages`);
    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.headers.Authorization, "Bot tok");
    assert.deepEqual(calls[0]!.body, { content: "hi", nonce: "n1", enforce_nonce: true, allowed_mentions: { parse: [] } });
  });

  it("starts a thread from a message, and returns the message id when the thread already exists", async () => {
    const { rest, calls } = stub([
      { status: 201, body: { id: "m9" } },
      { status: 400, body: { code: 160004, message: "already" } },
    ]);
    assert.deepEqual(await rest.createThreadFromMessage("c1", "m9", "T"), { id: "m9" });
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/c1/messages/m9/threads`);
    assert.equal(calls[0]!.method, "POST");
    assert.deepEqual(calls[0]!.body, { name: "T", auto_archive_duration: 1440 });
    assert.deepEqual(await rest.createThreadFromMessage("c1", "m9", "T"), { id: "m9" });
  });

  it("gets messages with a capped limit and maps them", async () => {
    const { rest, calls } = stub([
      {
        status: 200,
        body: [
          {
            id: "2",
            channel_id: "c1",
            author: { id: "u", username: "bob" },
            content: "x",
            timestamp: "2026-01-01T00:00:00.000Z",
            mentions: [{ id: "bot" }],
            message_reference: { message_id: "1" },
          },
        ],
      },
    ]);
    const [m] = await rest.getMessages("c1", 500);
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/c1/messages?limit=100`);
    assert.equal(calls[0]!.method, "GET");
    assert.deepEqual(m, {
      id: "2",
      channelId: "c1",
      author: { id: "u", name: "bob" },
      content: "x",
      timestamp: Date.parse("2026-01-01T00:00:00.000Z"),
      mentions: ["bot"],
      reference: { messageId: "1" },
    });
  });

  it("looks up a channel's parent once and caches it", async () => {
    const { rest, calls } = stub([{ status: 200, body: { id: "t1", parent_id: "c1" } }]);
    assert.deepEqual(await rest.getChannel("t1"), { id: "t1", parentId: "c1" });
    assert.deepEqual(await rest.getChannel("t1"), { id: "t1", parentId: "c1" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/t1`);
  });

  it("maps 404 and Unknown Channel to gone, other errors to DiscordHttpError", async () => {
    const { rest } = stub([
      { status: 404, body: { message: "nf" } },
      { status: 403, body: { code: 10003, message: "Unknown Channel" } },
      { status: 500 },
    ]);
    await assert.rejects(rest.sendMessage("c", "x", "n"), DiscordGoneError);
    await assert.rejects(rest.sendMessage("c", "x", "n"), DiscordGoneError);
    await assert.rejects(rest.sendMessage("c", "x", "n"), (e: unknown) => e instanceof DiscordHttpError && e.status === 500);
  });
});
