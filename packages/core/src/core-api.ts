// The core API object a running Pivot hands out: each entry point guarded so a closing or failed session answers
// `unavailable` (retryable) instead of a Durable error.
import { type Harness, ReadOnlySession, SessionFailed, StorageRequestError } from "@earendil-works/pi-durable";
import { abortMain } from "./abort-main.ts";
import { setAgent } from "./agent-settings.ts";
import type { ConsoleCore, ReadQuery } from "./api.ts";
import { clearMain } from "./clear.ts";
import { withdraw } from "./withdraw.ts";
import { createTicket } from "./create-ticket.ts";
import { deliver } from "./deliver.ts";
import { readEntries, watchEntries } from "./entries.ts";
import { CoreError } from "./errors.ts";
import { inboxAction } from "./inbox.ts";
import { killJob, listJobs } from "./jobs.ts";
import { abortCompaction, compact } from "./manual-compaction.ts";
import { dismissReceipt } from "./outbox.ts";
import { progress } from "./progress.ts";
import { read } from "./read.ts";
import { receive } from "./receive.ts";
import { reply } from "./reply.ts";
import { report } from "./report.ts";
import { retry } from "./retry.ts";
import type { Runtime } from "./runtime-context.ts";
import { stop } from "./stop.ts";
import { resolveTicketId } from "./ticket-names.ts";

function translate(error: unknown, ended: boolean): unknown {
  if (error instanceof CoreError) return error;
  if (ended || error instanceof SessionFailed || error instanceof StorageRequestError || error instanceof ReadOnlySession) {
    const message = error instanceof Error ? error.message : String(error);
    return new CoreError("unavailable", `Pivot is unavailable: ${message}`, { cause: error });
  }
  return error;
}

export function createApi(
  runtime: Runtime,
  flags: { closing: boolean; ended: boolean },
  harness: Harness,
): { api: ConsoleCore; guarded: <T>(body: () => Promise<T>) => Promise<T> } {
  async function guarded<T>(body: () => Promise<T>): Promise<T> {
    if (flags.closing) throw new CoreError("unavailable", "Pivot is closing");
    try {
      return await body();
    } catch (error) {
      if (error instanceof CoreError) throw error;
      throw translate(error, flags.ended || (await sessionEnded()));
    }
  }
  // A failed commit rejects its caller first; the session's end follows within the same turn of the event loop.
  async function sessionEnded(): Promise<boolean> {
    return Promise.race([
      harness.closed.then(() => true),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ]);
  }
  return { api: entryPoints(runtime, guarded), guarded };
}

// Every entry point, each run through `guarded`; the bodies live in one module per concept.
function entryPoints(runtime: Runtime, guarded: <T>(body: () => Promise<T>) => Promise<T>): ConsoleCore {
  return {
    receive: (trigger, options) => guarded(async () => receive(runtime, trigger, options)),
    createTicket: (request) => guarded(() => createTicket(runtime, request)),
    deliver: (request) => guarded(async () => deliver(runtime, { ...request, ticketId: await resolveTicketId(runtime.harness, request?.ticketId) })),
    reply: (request) => guarded(() => reply(runtime, request)),
    report: (request) => guarded(() => report(runtime, request)),
    progress: (request) => guarded(() => progress(runtime, request)),
    stop: (request) => guarded(async () => stop(runtime, { ...request, ticketId: await resolveTicketId(runtime.harness, request?.ticketId) })),
    retry: (request) => guarded(async () => retry(runtime, { ...request, ticketId: await resolveTicketId(runtime.harness, request?.ticketId) })),
    read: <Q extends ReadQuery>(query: Q) => guarded(async () => read(runtime, query.kind === "ticket" ? { ...query, ticketId: await resolveTicketId(runtime.harness, query.ticketId) } : query)),
    entries: (query) => guarded(() => readEntries(runtime, query)),
    watchEntries: (input, listener, partialListener, blockListener, activityListener) => guarded(() => watchEntries(runtime, input, listener, partialListener, blockListener, activityListener)),
    setAgent: (input) => guarded(() => setAgent(runtime, input)),
    abortMain: () => guarded(() => abortMain(runtime)),
    jobs: () => guarded(() => listJobs(runtime)),
    killJob: (input) => guarded(() => killJob(runtime, input.jobId, "a person stopped it from the page")),
    dismissReceipt: (input) => guarded(() => dismissReceipt(runtime, input.messageId, input.by)),
    compact: (input) => guarded(() => compact(runtime, input)),
    abortCompaction: (input) => guarded(() => abortCompaction(runtime, input)),
    clearMain: (input) => guarded(() => clearMain(runtime, input)),
    withdraw: (input) => guarded(() => withdraw(runtime, input)),
    inbox: (action) => guarded(() => inboxAction(runtime, action)),
  };
}
