import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createDiscordRest, DISCORD_API, DISCORD_EPOCH_MS, DiscordHttpError, messageEventFromRaw, snowflakeAt } from "../src/rest.ts";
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
    const timestamp = "2026-01-01T00:00:00.123Z";
    const id = snowflakeAt(Date.parse(timestamp));
    const { rest, calls } = stub([{ status: 200, body: { id, timestamp } }]);
    assert.deepEqual(await rest.sendMessage("c1", "hi", "n1"), { id, timestamp: Date.parse(timestamp) });
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/c1/messages`);
    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.headers.Authorization, "Bot tok");
    assert.deepEqual(calls[0]!.body, { content: "hi", nonce: "n1", enforce_nonce: true, allowed_mentions: { parse: [] } });
    assert.equal(calls.length, 1);
  });

  it("sends a reply with a message_reference, and reacts with an encoded emoji", async () => {
    const { rest, calls } = stub([{ status: 200, body: { id: "2", timestamp: "2026-01-01T00:00:00.000Z" } }, { status: 204 }]);
    await rest.sendMessage("c1", "hi", "n1", "m1");
    assert.deepEqual((calls[0]!.body as Record<string, unknown>).message_reference, { message_id: "m1", fail_if_not_exists: false });
    await rest.addReaction("c1", "m1", "\u{1F440}");
    assert.equal(calls[1]!.method, "PUT");
    assert.equal(calls[1]!.url, `${DISCORD_API}/channels/c1/messages/m1/reactions/%F0%9F%91%80/@me`);
  });

  it("rejects malformed post evidence from Discord instead of returning bare success", async () => {
    const { rest } = stub([{ status: 200, body: { id: snowflakeAt(Date.UTC(2026, 0, 1)) } }]);
    await assert.rejects(rest.sendMessage("c1", "hi", "n1"), /invalid message id or timestamp/);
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

  it("reads a page before an exclusive message id using the same REST mapping", async () => {
    const raw = { id: "10", channel_id: "100", author: { id: "u", username: "Dev" }, content: "earlier discussion", timestamp: "2026-01-01T00:00:00.000Z" };
    const { rest, calls } = stub([{ status: 200, body: [raw] }]);
    const messages = await rest.getMessages("100", 25, "20");
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/100/messages?limit=25&before=20`);
    assert.equal(calls[0]!.method, "GET");
    assert.deepEqual(messages, [{ id: "10", channelId: "100", author: { id: "u", name: "Dev" }, content: "earlier discussion", timestamp: Date.parse(raw.timestamp), mentions: [] }]);
  });

  it("maps a reply's embedded target, a deleted target (null) and a forward", () => {
    const raw = { id: "5", channel_id: "c1", author: { id: "u", username: "bob" }, content: "yes", timestamp: "2026-01-01T00:00:00.000Z" };
    const target = { id: "4", author: { id: "bot", username: "pivot", global_name: "Pivot", bot: true }, content: "Shall I?" };
    assert.deepEqual(messageEventFromRaw({ ...raw, message_reference: { message_id: "4", channel_id: "c1" }, referenced_message: target }).reference, {
      messageId: "4",
      channelId: "c1",
      authorId: "bot",
      message: { author: { id: "bot", name: "Pivot", bot: true }, content: "Shall I?" },
    });
    assert.deepEqual(messageEventFromRaw({ ...raw, message_reference: { message_id: "4" }, referenced_message: null }).reference, { messageId: "4", message: null });
    assert.deepEqual(messageEventFromRaw({ ...raw, message_reference: { message_id: "4", type: 1 } }).reference, { messageId: "4", forward: true });
  });

  it("reads one message by id", async () => {
    const { rest, calls } = stub([{ status: 200, body: { id: "4", channel_id: "c1", author: { id: "u", username: "bob" }, content: "hi", timestamp: "2026-01-01T00:00:00.000Z" } }]);
    const message = await rest.getMessage("c1", "4");
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/c1/messages/4`);
    assert.equal(calls[0]!.method, "GET");
    assert.equal(message.content, "hi");
  });

  it("a message read that Discord answers 404 throws DiscordGoneError", async () => {
    const { rest } = stub([{ status: 404, body: { code: 10008, message: "Unknown Message" } }]);
    await assert.rejects(rest.getMessage("c1", "9"), DiscordGoneError);
  });

  it("keeps the nonce a gateway create event carries, as a string", () => {
    const raw = { id: "3", channel_id: "c1", author: { id: "bot", username: "Pivot", bot: true }, content: "Done.", timestamp: "2026-01-01T00:00:00.000Z" };
    assert.equal(messageEventFromRaw({ ...raw, nonce: "abc" }).nonce, "abc");
    assert.equal(messageEventFromRaw({ ...raw, nonce: 42 }).nonce, "42");
    assert.equal("nonce" in messageEventFromRaw(raw), false);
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

  it("gets messages after an id with a capped limit, sorted oldest first", async () => {
    const raw = (id: string) => ({ id, channel_id: "c1", author: { id: "u" }, content: id, timestamp: "2026-01-01T00:00:00.000Z" });
    const { rest, calls } = stub([{ status: 200, body: [raw("30"), raw("4"), raw("200")] }]);
    const messages = await rest.getMessagesAfter("c1", "3", 500);
    assert.equal(calls[0]!.url, `${DISCORD_API}/channels/c1/messages?after=3&limit=100`);
    assert.equal(calls[0]!.method, "GET");
    assert.deepEqual(messages.map((m) => m.id), ["4", "30", "200"]);
  });

  it("keeps owner_id from getChannel", async () => {
    const { rest } = stub([{ status: 200, body: { id: "t1", parent_id: "c1", owner_id: "bot" } }]);
    assert.deepEqual(await rest.getChannel("t1"), { id: "t1", parentId: "c1", ownerId: "bot" });
  });

  it("keeps the field detail Discord nests under errors, so a refusal says why", async () => {
    // The 400 that lost 8 answers in the dev state (2026-11-13): the top-level message says nothing usable.
    const { rest } = stub([
      {
        status: 400,
        body: {
          code: 50035,
          message: "Invalid Form Body",
          errors: { content: { _errors: [{ code: "BASE_TYPE_MAX_LENGTH", message: "Must be 2000 or fewer in length" }] } },
        },
      },
    ]);
    await assert.rejects(rest.sendMessage("c", "x".repeat(2440), "n"), (error: unknown) => {
      assert.ok(error instanceof DiscordHttpError);
      assert.equal(error.status, 400);
      assert.equal(error.message, "Invalid Form Body: Must be 2000 or fewer in length");
      return true;
    });
  });

  it("snowflakeAt puts the time in the high bits and clamps before the Discord epoch", () => {
    assert.equal(snowflakeAt(DISCORD_EPOCH_MS), "0");
    assert.equal(snowflakeAt(0), "0");
    assert.equal(BigInt(snowflakeAt(DISCORD_EPOCH_MS + 1000)) >> 22n, 1000n);
    assert.ok(BigInt(snowflakeAt(DISCORD_EPOCH_MS + 2)) > BigInt(snowflakeAt(DISCORD_EPOCH_MS + 1)));
  });
});
