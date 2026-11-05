// Manual live check of S1a against the real messenger channel from the settings file. NOT part of npm test; run only with the
// user's approval (roadmap: live channel checks only after approval). Needs the settings file (PIVOT_CONFIG or
// ~/.pivot/bot/config.json) written by setup and completed with its `providers` and `models` sections, the bot registered in agent-messenger,
// and ~/.pivot/bot/auth.json holding the chosen model provider's key.
//
//   node packages/e2e/live/discord-live.ts
//
// A bot cannot address itself (the messenger drops its own messages), so a person posts the message: the script waits
// for one addressed Trigger in the channel, then expects Pivot's thread with an ack and the result, and finally checks
// that repeating the Trigger and createTicket creates nothing new. It never prints a credential.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { buildModels, composeFromConfig, loadAuth, loadPivotConfig, startPivotHost } from "@pivot/host";
import type { Trigger } from "@pivot/plugin-sdk";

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

const config = await loadPivotConfig();
const models = await buildModels(config, await loadAuth());
const scratch = await mkdtemp(join(tmpdir(), "pivot-live-"));

// The configured messengers, observed: the first addressed Trigger is kept so it can be replayed.
let resolveFirst!: (trigger: Trigger) => void;
const firstTrigger = new Promise<Trigger>((resolve) => {
  resolveFirst = resolve;
});
const composed = composeFromConfig({
  config,
  agentDir: scratch,
  wrapMessenger: (_entryId, messenger) => ({
    ...messenger,
    start: (receive, context) =>
      messenger.start(async (trigger) => {
        await receive(trigger);
        if (trigger.addressed) resolveFirst(trigger);
      }, context),
  }),
});

const host = await startPivotHost({
  ...models,
  openStorage: () => openNodeSqliteStorage(join(scratch, "pivot.sqlite")),
  plugins: composed.plugins,
  executors: composed.executors,
  ...(composed.defaultExecutor ? { defaultExecutor: composed.defaultExecutor } : {}),
  messengers: composed.messengers,
});

try {
  const core = host.current()?.core ?? fail("Pivot did not open");
  console.log(`Pivot is listening. In the configured channel, @mention the Pivot bot with: Write hello.txt containing hi and tell me when done.`);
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
