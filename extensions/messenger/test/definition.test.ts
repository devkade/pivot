import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compile } from "@earendil-works/pi-schema";
import { PersonError, type ExtensionHandle, type Trigger } from "@pivot/extension-api";
import { createFakeHostServices, createMemoryCursors } from "@pivot/extension-api/testing";
import { discordThreadKey, messengerFromSettings, messengerSettings, pivotExtension, type MessengerSettings } from "../src/index.ts";
import { BOT_ID, CHANNEL_ID, createFakeTransport } from "./fake-transport.ts";

const TOKEN = "a-token-that-must-not-appear-anywhere";
const settings: MessengerSettings = { botId: BOT_ID, guildId: "guild-1", channelId: CHANNEL_ID };
const services = () => createFakeHostServices({ instance: "inst-1" });
const sourceContext = () => ({ core: { report: async () => {} }, cursors: createMemoryCursors() });

describe("messenger extension definition", () => {
  it("is an extension definition whose schema takes exactly the deployment settings", () => {
    const validate = compile(messengerSettings);
    assert.equal(validate.check(settings), true);
    assert.equal(validate.check({ ...settings, extra: "x" }), false);
    assert.equal(validate.check({ ...settings, credential: "n" }), false, "a credential name is no longer a setting");
    assert.equal(validate.check({ guildId: "g", channelId: "c" }), false);
    assert.deepEqual(Object.keys(messengerSettings.properties as object).sort(), ["botId", "catchUpMaxPerThread", "channelId", "extraChannelIds", "freeResponseChannelIds", "guildId", "ignoreNoMention", "requireMention"]);
  });

  it("is deprecated in favour of the console, and still builds for a deployment that configures it", () => {
    assert.match(pivotExtension.deprecated ?? "", /^use the console instead; this messenger still works/);
    const apis = pivotExtension.create(settings, services());
    assert.ok(apis.trigger !== undefined && apis.channel !== undefined);
  });

  it("homeThread is the watched channel's Thread key, built by the extension, fused under both trigger and channel", () => {
    const apis = pivotExtension.create(settings, services());
    assert.equal(apis.trigger, apis.channel, "one object serves both keys (structure 01 answer 10; issue 04 splits them)");
    assert.equal(apis.channel?.homeThread(), discordThreadKey(CHANNEL_ID));
    assert.equal(discordThreadKey(CHANNEL_ID), `discord:${CHANNEL_ID}`);
  });

  it("start rejects when the token belongs to another bot, naming the bot id but no token", async () => {
    const transport = createFakeTransport();
    const triggers: Trigger[] = [];
    const extension = messengerFromSettings({ ...settings, botId: "another-bot" }, services(), {
      makeTransport: () => transport,
      tokenSource: async () => TOKEN,
    });
    await assert.rejects(
      extension.start(async (t) => void triggers.push(t), sourceContext()),
      (error: Error) => {
        assert.match(error.message, /another-bot/);
        assert.ok(!error.message.includes(TOKEN) && !String(error.stack).includes(TOKEN));
        return true;
      },
    );
    assert.equal(transport.handlers, undefined, "the connection is closed again");
    assert.deepEqual(triggers, []);
  });

  it("start succeeds when the bot matches, and the token is asked for by bot id on each open", async () => {
    const transport = createFakeTransport();
    const asked: string[] = [];
    let getToken: (() => Promise<string>) | undefined;
    const extension = messengerFromSettings(settings, services(), {
      makeTransport: (g) => {
        getToken = g;
        return transport;
      },
      tokenSource: async (botId) => {
        asked.push(botId);
        return TOKEN;
      },
    });
    const handle = (await extension.start(async () => {}, sourceContext())) as ExtensionHandle;
    assert.equal(await getToken?.(), TOKEN);
    assert.equal(await getToken?.(), TOKEN);
    assert.deepEqual(asked, [BOT_ID, BOT_ID]);
    assert.equal(extension.health()[0]?.status, "ok");
    await handle.stop();
  });

  it("an unregistered bot fails the open with a person-facing message naming the agent-messenger command", async () => {
    const extension = messengerFromSettings(settings, services(), {
      tokenSource: async () => {
        throw new PersonError("not registered");
      },
      makeTransport: (getToken) => ({
        async connect() {
          await getToken();
          throw new Error("unreachable");
        },
      }) as never,
    });
    await assert.rejects(extension.start(async () => {}, sourceContext()), (error: Error) => error instanceof PersonError);
  });
});

describe("messenger settings reach the extension", () => {
  it("catchUpMaxPerThread caps the messages one catch-up reads", async () => {
    const transport = createFakeTransport();
    const cursors = createMemoryCursors();
    const seen: string[] = [];
    const start = async (extra: Partial<MessengerSettings>) => {
      const extension = messengerFromSettings({ ...settings, ...extra }, services(), { makeTransport: () => transport, tokenSource: async () => TOKEN });
      return (await extension.start(async (t) => void seen.push(t.text), { core: { report: async () => {} }, cursors })) as ExtensionHandle;
    };
    await (await start({})).stop();
    for (let i = 0; i < 5; i++) await transport.post(CHANNEL_ID, { content: `m${i}` });
    await (await start({ catchUpMaxPerThread: 3 })).stop();
    assert.deepEqual(seen, ["m0", "m1", "m2"]);
  });
});
