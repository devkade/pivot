import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import type { PluginHandle, Trigger } from "@pivot/plugin-sdk";
import { createFakeHostServices, createMemoryCursors } from "@pivot/plugin-sdk/testing";
import { discordThreadKey, messengerFromSettings, messengerSettings, pivotPlugin, type MessengerSettings } from "../src/index.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport } from "./fake-transport.ts";

const TOKEN = "a-token-that-must-not-appear-anywhere";
const settings: MessengerSettings = { botId: BOT_ID, guildId: "guild-1", channelId: CHANNEL_ID, credential: "bot-cred" };
const services = () => createFakeHostServices({ instance: "inst-1", credentials: { "bot-cred": TOKEN } });
const sourceContext = () => ({ core: { report: async () => {} }, cursors: createMemoryCursors() });

describe("messenger plugin definition", () => {
  it("is a messenger definition whose schema takes exactly the four deployment settings", () => {
    assert.equal(pivotPlugin.kind, "messenger");
    const validate = compile(messengerSettings);
    assert.equal(validate.check(settings), true);
    assert.equal(validate.check({ ...settings, extra: "x" }), false);
    assert.equal(validate.check({ guildId: "g", channelId: "c", credential: "n" }), false);
    assert.deepEqual(Object.keys(messengerSettings.properties as object).sort(), ["botId", "channelId", "credential", "guildId"]);
  });

  it("homeThread is the watched channel's Thread key, built by the plugin", () => {
    const plugin = pivotPlugin.create(settings, services());
    assert.equal((plugin as { homeThread(): string }).homeThread(), discordThreadKey(CHANNEL_ID));
    assert.equal(discordThreadKey(CHANNEL_ID), `discord:${CHANNEL_ID}`);
  });

  it("start rejects when the token belongs to another bot, naming the credential but no token", async () => {
    const transport = createFakeTransport();
    const triggers: Trigger[] = [];
    const plugin = messengerFromSettings({ ...settings, botId: "another-bot" }, services(), () => transport);
    await assert.rejects(
      plugin.start(async (t) => void triggers.push(t), sourceContext()),
      (error: Error) => {
        assert.match(error.message, /bot-cred/);
        assert.ok(!error.message.includes(TOKEN) && !String(error.stack).includes(TOKEN));
        return true;
      },
    );
    assert.equal(transport.handlers, undefined, "the connection is closed again");
    assert.deepEqual(triggers, []);
  });

  it("start succeeds when the bot matches, and the token comes only through services.credential", async () => {
    const transport = createFakeTransport();
    const asked: string[] = [];
    const host = { ...services(), credential: async (name: string) => (asked.push(name), TOKEN) };
    let getToken: (() => Promise<string>) | undefined;
    const plugin = messengerFromSettings(settings, host, (g) => ((getToken = g), transport));
    const handle = (await plugin.start(async () => {}, sourceContext())) as PluginHandle;
    assert.equal(await getToken?.(), TOKEN);
    assert.deepEqual(asked, ["bot-cred"]);
    assert.equal(plugin.health()[0]?.status, "ok");
    await handle.stop();
  });
});
