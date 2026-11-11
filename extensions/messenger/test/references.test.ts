import assert from "node:assert/strict";
import { test } from "node:test";
import { makeTrigger } from "@pivot/extension-api/testing";
import { createDiscordMessenger, discordThreadKey, MAX_REFERENCES } from "../src/index.ts";
import { CHANNEL_ID, createFakeTransport, TEST_CONFIG } from "./fake-transport.ts";

const GUILD = TEST_CONFIG.guildId;
const THREAD = "123456789012345678";
const MESSAGE = "223456789012345678";

function messenger() {
  return createDiscordMessenger(TEST_CONFIG, createFakeTransport());
}

const cases: readonly { readonly name: string; readonly text: string; readonly keys: readonly string[] }[] = [
  { name: "link to a thread", text: `look at https://discord.com/channels/${GUILD}/${THREAD}`, keys: [THREAD] },
  {
    name: "link to a message in the watched channel points at the channel and the thread started from it",
    text: `https://discord.com/channels/${GUILD}/${CHANNEL_ID}/${MESSAGE}`,
    keys: [CHANNEL_ID, MESSAGE],
  },
  {
    name: "link to a message in a thread points at the thread only",
    text: `https://ptb.discordapp.com/channels/${GUILD}/${THREAD}/${MESSAGE}`,
    keys: [THREAD],
  },
  { name: "link into another guild", text: `https://discord.com/channels/other-guild/${THREAD}`, keys: [] },
  { name: "thread mention", text: `continue in <#${THREAD}> please`, keys: [THREAD] },
  {
    name: "two references keep first-occurrence order",
    text: `<#${MESSAGE}> then https://discord.com/channels/${GUILD}/${THREAD}`,
    keys: [MESSAGE, THREAD],
  },
  {
    name: "a duplicate reference appears once",
    text: `https://discord.com/channels/${GUILD}/${THREAD} and again <#${THREAD}>`,
    keys: [THREAD],
  },
  { name: "plain text", text: "please also check the tests", keys: [] },
  { name: "malformed ids", text: `<#12345> <#abc> https://discord.com/channels/${GUILD}/not-a-number`, keys: [] },
];

for (const c of cases) {
  test(`extractReferences: ${c.name}`, () => {
    const found = messenger().extractReferences!(makeTrigger({ text: c.text }));
    assert.deepEqual(found, c.keys.map(discordThreadKey));
  });
}

test("extractReferences returns at most MAX_REFERENCES Threads", () => {
  const ids = Array.from({ length: MAX_REFERENCES + 3 }, (_, i) => String(100000000000000000n + BigInt(i)));
  const found = messenger().extractReferences!(makeTrigger({ text: ids.map((id) => `<#${id}>`).join(" ") }));
  assert.deepEqual(found, ids.slice(0, MAX_REFERENCES).map(discordThreadKey));
});

test("attachable is false for the watched channel and true for a thread", () => {
  const extension = messenger();
  assert.equal(extension.attachable!(discordThreadKey(CHANNEL_ID)), false);
  assert.equal(extension.attachable!(discordThreadKey(THREAD)), true);
});
