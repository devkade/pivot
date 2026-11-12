import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { discordTransportContract } from "@pivot/extension-messenger/testing";
import { CHANNEL_ID as FAKE_CHANNEL_ID, createFakeDiscord } from "./discord-fake.ts";
import { CHANNEL_ID as PERSISTENT_CHANNEL_ID, createPersistentDiscord, initDiscordState } from "../recovery/discord-persistent.ts";

discordTransportContract("e2e fake discord", () => ({ transport: createFakeDiscord(), channelId: FAKE_CHANNEL_ID }));

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

discordTransportContract("e2e persistent discord", () => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-discord-contract-"));
  dirs.push(dir);
  const path = join(dir, "discord.json");
  initDiscordState(path);
  return { transport: createPersistentDiscord(path), channelId: PERSISTENT_CHANNEL_ID };
});
