// Manual live check of S1a against the real messenger channel from the settings file. NOT part of npm test; run only with the
// user's approval (roadmap: live channel checks only after approval). Needs the settings file (PIVOT_CONFIG or
// ~/.pivot/bot/config.json) written by setup and completed with its `models` section, the bot registered in agent-messenger,
// and Pi (~/.pi/agent) logged in to the chosen model provider.
//
//   node packages/e2e/live/discord-live.ts
//
// A bot cannot address itself (the messenger drops its own messages), so a person posts the message: the script waits
// for one addressed Trigger, then checks for two Main replies in the Ticket's thread and replays the Trigger.
// The operator verifies that the first reply announces the start and the second reports the result.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { buildModels, composeFromConfig, loadPivotConfig, openPiModels, startPivotHost } from "@pivot/host";
import type { Trigger } from "@pivot/extension-api";

const WAIT_MS = 10 * 60_000;

function fail(message: string): never {
  throw new Error(`live check FAILED: ${message}`);
}

function within<T>(promise: Promise<T>, what: string): Promise<T> {
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), WAIT_MS);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitFor<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const until = Date.now() + WAIT_MS;
  while (Date.now() < until) {
    const value = await read();
    if (value !== undefined) return value;
    await delay(2_000);
  }
  return fail(`timed out waiting for ${what}`);
}

const config = await loadPivotConfig();
const models = await buildModels(config, await openPiModels());
const scratch = await mkdtemp(join(tmpdir(), "pivot-live-"));

// The configured messengers, observed: the first addressed Trigger is kept so it can be replayed.
const { promise: firstTrigger, resolve: resolveFirst } = Promise.withResolvers<Trigger>();
const composed = composeFromConfig({
  config,
  agentDir: scratch,
  wrapTrigger: (_entryId, trigger) => ({
    ...trigger,
    start: (receive, context) =>
      trigger.start(async (trigger) => {
        await receive(trigger);
        if (trigger.addressed) resolveFirst(trigger);
      }, context),
  }),
});

const confirmedPosts = new Map<string, Set<string>>();

const host = await startPivotHost({
  ...models,
  openStorage: () => openNodeSqliteStorage(join(scratch, "pivot.sqlite")),
  extensions: composed.extensions,
  builtinExecutor: composed.builtinExecutor,
  executors: composed.executors,
  ...(composed.defaultExecutor ? { defaultExecutor: composed.defaultExecutor } : {}),
  messengers: composed.messengers,
  onEvent(event) {
    if (event.kind !== "receipt" || event.result !== "sent" || event.messageId.startsWith("open:")) return;
    const ids = confirmedPosts.get(event.threadKey) ?? new Set<string>();
    ids.add(event.messageId);
    confirmedPosts.set(event.threadKey, ids);
  },
});

try {
  const core = host.current()?.core ?? fail("Pivot did not open");
  console.log(`Pivot is listening. In the configured channel, @mention the Pivot bot with: Write hello.txt containing hi and tell me when done.`);
  const trigger = await within(firstTrigger, "an addressed message");
  console.log(`received message ${trigger.triggerId}`);

  const ticketId = await waitFor(async () => {
    const disposition = await core.read({ kind: "disposition", source: trigger.source, triggerId: trigger.triggerId });
    return disposition?.kind === "main-session" ? disposition.started[0] : undefined;
  }, "a Ticket");

  const done = await waitFor(async () => {
    const view = await core.read({ kind: "ticket", ticketId });
    return view && view.stage !== "open" ? view : undefined;
  }, "the Ticket to end");
  if (done.stage !== "completed") fail(`Ticket ended ${done.stage}`);
  console.log(`Ticket completed: ${done.outcome?.text ?? ""}`);
  await waitFor(async () => (confirmedPosts.get(done.startThread)?.size ?? 0) >= 2 ? true : undefined,
    `two Main replies in ${done.startThread}`);
  console.log(`In ${done.startThread}, verify Main's start announcement comes before the result.`);

  const replay = await core.receive(trigger);
  if (replay.result !== "duplicate") fail(`replayed Trigger was ${replay.result}`);
  const again = await core.createTicket({ source: trigger.source, triggerId: trigger.triggerId, brief: done.brief });
  if (again.created || again.ticketId !== ticketId) fail("repeating createTicket made a new Ticket");
  const open = await core.read({ kind: "open-tickets" });
  if (open.length !== 0) fail(`${open.length} Ticket(s) still open after the replay`);
  console.log("Automated checks passed: two Main replies reached the Ticket thread and replay created nothing new. Verify message content and order in Discord.");
} finally {
  await host.close();
}
