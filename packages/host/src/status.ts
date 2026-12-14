import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { readStatus, type PivotStatus, type StatusOptions } from "@pivot/core";
import { DEFAULT_TIME_ZONE, formatTime } from "@pivot/extension-api";
import { STORAGE_PATH } from "./paths.ts";
import { openSqliteStorage, withSnapshot } from "./storage.ts";

export class StatusError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatusError";
  }
}

/** Only for a private copy. Opening Durable here also exercises its migrations. */
export async function inspectCopy(path: string, options: StatusOptions = {}): Promise<PivotStatus> {
  const models = createModels({ credentials: new InMemoryCredentialStore() });
  return readStatus(await openSqliteStorage(path), models, options);
}

export async function readStatusOf(path: string = STORAGE_PATH, options: StatusOptions = {}): Promise<PivotStatus> {
  try {
    return await withSnapshot(path, (snapshot) => inspectCopy(snapshot, options));
  } catch (error) {
    throw new StatusError(error instanceof Error ? error.message : String(error));
  }
}

const iso = (ms: number, timeZone: string): string => (ms > 0 ? formatTime(ms, timeZone) : "never");
const list = (items: readonly string[]): string => (items.length === 0 ? "none" : items.join(", "));
const quoted = (text: string): string => JSON.stringify(text);

/** What the settings say the HTTP server does. Absent: this caller did not read the settings, so no line is printed. */
export interface StatusServer {
  readonly enabled: boolean;
  // Absent with `enabled`: an ephemeral port chosen at startup, which a snapshot of the database cannot know.
  readonly port?: number;
  // `server.tailscale`. What it says, not what Tailscale answers: the Serve mapping is the supervisor's, and asking
  // the CLI about it is not something a status read of a database snapshot does.
  readonly tailscale?: { readonly enabled: boolean; readonly allow?: readonly string[] };
}

function serverLine(server: StatusServer): string {
  if (!server.enabled) return "server: off (server.enabled is false; nothing listens)";
  return server.port === undefined ? "server: on, port chosen at startup" : `server: on, http://127.0.0.1:${server.port}/`;
}

function tailnetLine(server: StatusServer): string {
  if (server.tailscale?.enabled !== true) return "tailnet: off (server.tailscale.enabled is false; the server answers loopback only)";
  // The supervisor starts the publisher only once something holds the public port (supervisor-cli.ts), so with no HTTP
  // server the flag is a request nothing acts on: saying it is on would send the operator to a log that never has it.
  if (!server.enabled) return "tailnet: off (server.tailscale.enabled is true, but server.enabled is false: the supervisor starts no HTTP server, so nothing is published)";
  const who = server.tailscale.allow === undefined ? "the machine owner's login" : server.tailscale.allow.join(", ");
  const where = server.port === undefined ? "the public port" : `port ${server.port}`;
  return `tailnet: on for ${who} on ${where}; the supervisor publishes it, so its state is in the supervisor's log`;
}

// `timeZone`: the instance's zone for every time printed; the default keeps ISO 8601 UTC, the text a status always had.
export function formatStatus(status: PivotStatus, path: string, timeZone: string = DEFAULT_TIME_ZONE, server?: StatusServer): string[] {
  const at = (ms: number): string => iso(ms, timeZone);
  const lines = [`pivot status: snapshot of ${path} at ${at(status.asOf)}`];
  if (server !== undefined) lines.push(serverLine(server), tailnetLine(server));
  const counts = Object.entries(status.counts).filter(([, count]) => count > 0);
  lines.push(`tickets: ${counts.length === 0 ? "none" : counts.map(([name, count]) => `${name} ${count}`).join(", ")}`);

  // `<slug>-<ticketId>`: the id a person reads in a thread and on a Report relay (core slug.ts).
  const ticket = (item: PivotStatus["open"][number]): string[] => [
    `  ${item.displayId}  ${item.stage}/${item.status}  ${quoted(item.title)}`,
    `    start ${item.startThread}; attached ${list(item.threads.slice(1))}; assignments ${item.assignments}; updated ${at(item.updatedAt)}`,
    ...(item.model === undefined ? [] : [`    model: ${item.model.provider}/${item.model.model}`]),
    ...(item.thinkingLevel === undefined ? [] : [`    thinking: ${item.thinkingLevel}`]),
  ];
  lines.push(`open tickets (${status.open.length}):`, ...status.open.flatMap(ticket));
  lines.push(`recent finished tickets (${status.recent.length}):`, ...status.recent.flatMap(ticket));

  lines.push(`running shell jobs (${status.jobs.length}):`);
  for (const job of status.jobs) {
    const owner = job.owner.kind === "main" ? "main" : `ticket ${job.owner.ticketId}`;
    lines.push(`  ${job.id}  ${owner}; pid ${job.pid}; started ${at(job.startedAtMs)}; output ${job.out}`, `    ${quoted(job.command)}`);
  }

  lines.push(`pending receipts (${status.pendingReceipts.length}):`);
  for (const receipt of status.pendingReceipts) {
    lines.push(`  ${receipt.messageId}  thread ${receipt.threadKey}; attempts ${receipt.attempts}; created ${at(receipt.createdAt)}; last attempt ${at(receipt.lastAttemptAt)}`);
  }

  // The person's own view of a lost answer: the health board is Main's, this is theirs.
  lines.push(`undelivered answers (${status.failedReceipts.length}):`);
  for (const receipt of status.failedReceipts) {
    const error = receipt.lastError === undefined ? "" : `; last error ${quoted(receipt.lastError)}`;
    lines.push(`  ${receipt.messageId}  thread ${receipt.threadKey}; ${receipt.chars} chars; attempts ${receipt.attempts}; gave up ${at(receipt.updatedAt)}${error}`);
  }

  lines.push(`last trigger per thread (${status.threads.latest.length} of ${status.threads.total}, newest first):`);
  for (const thread of status.threads.latest) {
    const trigger = thread.trigger;
    if (trigger === undefined) {
      lines.push(`  ${thread.threadKey}  trigger ${thread.triggerId}; record not found`);
      continue;
    }
    const outcome = trigger.disposition === "main-session" ? `main-session; started ${list(trigger.started)}; delivered ${list(trigger.delivered)}` : trigger.disposition;
    const answerer = thread.channel === undefined ? "" : ` answered via ${thread.channel};`;
    lines.push(
      `  ${thread.threadKey}${answerer}  trigger ${thread.triggerId} from ${trigger.source.entry}; ${at(trigger.receivedAt)}; addressed ${trigger.addressed ? "yes" : "no"}; ${outcome}`,
    );
  }
  return lines;
}
