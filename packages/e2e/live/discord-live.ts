// Manual live check of S1a against the real Discord test channel. NOT part of npm test; run only with the user's
// approval (roadmap: live channel checks only after approval). Needs ~/.pivot/bot/auth.json (provision-auth command)
// and the opencodex provider in ~/.pi/agent/models.json.
//
//   node packages/e2e/live/discord-live.ts
//
// A bot cannot address itself (the messenger drops its own messages), so a person posts the message: the script waits
// for one addressed Trigger in the channel, then expects Pivot's thread with an ack and the result, and finally checks
// that repeating the Trigger and createTicket creates nothing new. It never prints a credential.
import { mkdtemp } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { loadAuth, loadOpencodexModels, startPivotHost, tokenGetter } from "@pivot/host";
import { createDiscordMessenger, DISCORD_PLUGIN_NAME } from "@pivot/plugin-messenger";
import { durableExecutorFacet, PLUGIN_NAME as EXECUTOR } from "@pivot/plugin-executor-durable";
import type { MessengerPlugin, Trigger } from "@pivot/plugin-sdk";
import { definePivotPluginFacet } from "@pivot/plugin-sdk/chord";

const GUILD_ID = "1459872956611039346";
const CHANNEL_ID = "1567251965082210424";
const WAIT_MS = 10 * 60_000;

function fail(message: string): never {
  console.error(`live check FAILED: ${message}`);
  process.exit(1);
}

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), WAIT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const credentials = await loadAuth();
const models = await loadOpencodexModels();
const scratch = await mkdtemp(join(tmpdir(), "pivot-live-"));

// The real messenger, observed: the first addressed Trigger is kept so it can be replayed.
const discord = createDiscordMessenger({ instance: "live", guildId: GUILD_ID, channelId: CHANNEL_ID, getToken: tokenGetter(credentials) });
let resolveFirst!: (trigger: Trigger) => void;
const firstTrigger = new Promise<Trigger>((resolve) => {
  resolveFirst = resolve;
});
const messenger: MessengerPlugin = {
  ...discord,
  start: (receive, context) =>
    discord.start(async (trigger) => {
      await receive(trigger);
      if (trigger.addressed) resolveFirst(trigger);
    }, context),
};

const host = await startPivotHost({
  ...models,
  openStorage: () => openNodeSqliteStorage(join(scratch, "pivot.sqlite")),
  plugins: [
    { name: "@pivot/plugin-messenger", facet: definePivotPluginFacet(messenger) },
    { name: EXECUTOR, facet: durableExecutorFacet({ workRoot: join(scratch, "work"), agentHome: join(homedir(), ".pivot", "agent", "home") }) },
  ],
  executor: EXECUTOR,
  messengers: [DISCORD_PLUGIN_NAME],
});

try {
  const core = host.current()?.core ?? fail("Pivot did not open");
  console.log(`Pivot is listening. In channel ${CHANNEL_ID}, @mention the Pivot bot with: Write hello.txt containing hi and tell me when done.`);
  const trigger = await within(firstTrigger, "an addressed message");
  console.log(`received message ${trigger.triggerId}`);

  const ticketId = await within(
    (async () => {
      for (;;) {
        const disposition = await core.read({ kind: "disposition", source: trigger.source, triggerId: trigger.triggerId });
        if (disposition?.kind === "main-session" && disposition.started.length > 0) return disposition.started[0]!;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    })(),
    "a Ticket",
  );
  const ack = await core.read({ kind: "receipt", messageId: `ack:${ticketId}` });
  if (ack?.status !== "sent") fail(`ack receipt is ${ack?.status ?? "missing"}`);
  console.log(`Ticket ${ticketId} opened; ack sent in ${ack.threadKey}`);

  const done = await within(
    (async () => {
      for (;;) {
        const view = await core.read({ kind: "ticket", ticketId });
        if (view && view.stage !== "open") return view;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    })(),
    "the Ticket to end",
  );
  if (done.stage !== "completed") fail(`Ticket ended ${done.stage}`);
  console.log(`Ticket completed: ${done.outcome?.text ?? ""}`);
  console.log("Check the thread in Discord: one ack, then the result.");

  const replay = await core.receive(trigger);
  if (replay.result !== "duplicate") fail(`replayed Trigger was ${replay.result}`);
  const again = await core.createTicket({ source: trigger.source, triggerId: trigger.triggerId, brief: done.brief });
  if (again.created || again.ticketId !== ticketId) fail("repeating createTicket made a new Ticket");
  const open = await core.read({ kind: "open-tickets" });
  if (open.length !== 0) fail(`${open.length} Ticket(s) still open after the replay`);
  console.log("live check PASSED: replay created nothing new");
} finally {
  await host.close();
}
