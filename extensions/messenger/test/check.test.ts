import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { agentMessengerTokenSource, checkMessengerSettings, pivotExtension, type MessengerSettings } from "../src/index.ts";

const TOKEN = "token-that-must-never-appear-in-a-check-result";
const settings: MessengerSettings = { botId: "B1", guildId: "G1", channelId: "C1" };

const dir = await mkdtemp(join(tmpdir(), "pivot-messenger-check-"));
after(() => rm(dir, { recursive: true, force: true }));

async function store(bots: object): Promise<string> {
  const path = join(dir, "discordbot-credentials.json");
  await writeFile(path, JSON.stringify({ current: null, bots, current_server: null, servers: {} }));
  await chmod(path, 0o600);
  return dir;
}

describe("messenger offline check", () => {
  it("passes when agent-messenger's store registers the bot, reading it the way the runtime does", async () => {
    const source = agentMessengerTokenSource(await store({ B1: { bot_id: "B1", bot_name: "one", token: TOKEN } }));
    const results = await checkMessengerSettings(settings, source);
    assert.deepEqual(results, [{ ok: true, message: "settings.botId: the bot is registered with agent-messenger" }]);
  });

  it("fails with the register command when the bot, or the whole store, is missing; no token or id in the message", async () => {
    for (const configDir of [await store({ B2: { bot_id: "B2", bot_name: "two", token: TOKEN } }), join(dir, "no-such-store")]) {
      const [result, ...rest] = await checkMessengerSettings(settings, agentMessengerTokenSource(configDir));
      assert.equal(result?.ok, false);
      assert.deepEqual(rest, []);
      assert.match(result!.message, /^settings\.botId: .*agent-discordbot auth set <token>$/);
      assert.ok(!result!.message.includes(TOKEN) && !result!.message.includes(settings.botId));
    }
  });

  it("is the definition's check, so the host can run it without building the extension", () => {
    assert.equal(typeof pivotExtension.check, "function");
  });
});
