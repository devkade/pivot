import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { OperatorError } from "@pivot/extension-api";
import { agentMessengerTokenSource } from "../src/index.ts";

const TOKEN_ONE = "token-one-must-never-appear-in-an-error";
const TOKEN_TWO = "token-two-must-never-appear-in-an-error";

const dir = await mkdtemp(join(tmpdir(), "pivot-bot-token-"));
after(() => rm(dir, { recursive: true, force: true }));

async function store(content: unknown): Promise<string> {
  const path = join(dir, "discordbot-credentials.json");
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
  await chmod(path, 0o600);
  return dir;
}

const registered = {
  current: { bot_id: "B1" },
  bots: { B1: { bot_id: "B1", bot_name: "one", token: TOKEN_ONE }, B2: { bot_id: "B2", bot_name: "two", token: TOKEN_TWO } },
  current_server: null,
  servers: {},
};

describe("agent-messenger token source", () => {
  it("returns the token registered for the bot id, not the store's current bot", async () => {
    const source = agentMessengerTokenSource(await store(registered));
    assert.equal(await source("B2"), TOKEN_TWO);
    assert.equal(await source("B1"), TOKEN_ONE);
  });

  it("reads the store again on each call, so a rotation reaches the next open", async () => {
    const source = agentMessengerTokenSource(await store(registered));
    assert.equal(await source("B1"), TOKEN_ONE);
    await store({ ...registered, bots: { B1: { bot_id: "B1", bot_name: "one", token: TOKEN_TWO } } });
    assert.equal(await source("B1"), TOKEN_TWO);
    await store({ ...registered, bots: {} });
    await assert.rejects(source("B1"), OperatorError);
  });

  it("an unregistered bot, a missing store or a damaged store fails with the register command and no token", async () => {
    const empty = await mkdtemp(join(tmpdir(), "pivot-bot-token-empty-"));
    try {
      for (const configDir of [await store(registered), empty, await store(`{ "bots": "${TOKEN_ONE}`)]) {
        await assert.rejects(agentMessengerTokenSource(configDir)("NOPE"), (error: Error) => {
          assert.ok(error instanceof OperatorError);
          assert.match(error.message, /bot NOPE is not registered with agent-messenger/);
          assert.match(error.message, /agent-discordbot auth set <token>/);
          assert.ok(!error.message.includes(TOKEN_ONE) && !error.message.includes(TOKEN_TWO) && error.cause === undefined);
          return true;
        });
      }
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});
