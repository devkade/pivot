// The core API object a running Pivot hands out: each entry point guarded so a closing or failed session answers
// `unavailable` (retryable) instead of a Durable error.
import { type Harness, ReadOnlySession, SessionFailed, StorageRequestError } from "@earendil-works/pi-durable";
import { abortMain } from "./abort-main.ts";
import { setAgent } from "./agent-settings.ts";
import type { ConsoleCore, ReadQuery } from "./api.ts";
import { clearMain } from "./clear.ts";
import { checkCompletion } from "./completion.ts";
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
import { prepareReportVisual } from "./report-visual.ts";
import { lookupReport } from "./report-lookup.ts";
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

/** Per-session admission and in-flight calls. A revision change invalidates an idle read. */
export interface WorkBarrier {
  state: "standby" | "open" | "draining" | "sealed";
  count: number;
  revision: number;
}

export function createApi(
  runtime: Runtime,
  flags: { closing: boolean; ended: boolean },
  harness: Harness,
  work: WorkBarrier,
) {
  async function guarded<T>(body: () => Promise<T>, allowSealed = false): Promise<T> {
    if (flags.closing || (work.state === "sealed" && !allowSealed)) throw new CoreError("unavailable", "Pivot is closing");
    work.count++;
    work.revision++;
    try {
      return await body();
    } catch (error) {
      if (error instanceof CoreError) throw error;
      throw translate(error, flags.ended || (await sessionEnded()));
    } finally {
      work.count--;
    }
  }
  async function admit<T>(body: () => Promise<T>): Promise<T> {
    if (work.state !== "open") throw new CoreError("unavailable", "Pivot is handing over. Retry shortly.");
    return guarded(body);
  }
  // A failed commit rejects its caller first; the session's end follows within the same turn of the event loop.
  async function sessionEnded(): Promise<boolean> {
    return Promise.race([
      harness.closed.then(() => true),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ]);
  }
  // Tool calls of an admitted turn (including Durable replay) can finish during a drain.
  // Only the external API starts new work. Both paths participate in the same count.
  return { api: entryPoints(runtime, guarded, admit), continuation: entryPoints(runtime, guarded, guarded), guarded, admit };
}

// Every entry point, each run through `guarded`; the bodies live in one module per concept.
type Guard = <T>(body: () => Promise<T>, allowSealed?: boolean) => Promise<T>;
function entryPoints(runtime: Runtime, guarded: Guard, admit: Guard): ConsoleCore {
  return {
    receive: (trigger, options) => admit(async () => receive(runtime, trigger, options)),
    createTicket: (request) => admit(() => createTicket(runtime, request)),
    deliver: (request) => admit(async () => deliver(runtime, { ...request, ticketId: await resolveTicketId(runtime.harness, request?.ticketId) })),
    reply: (request) => guarded(() => reply(runtime, request)),
    // A new completion Report is checked for its completion fields first, then its visual-first lead; both refusals
    // name the exact fix before any Ticket state changes. Older Reports without completion pass through unchanged.
    report: (request) => guarded(() => {
      if (request?.completion !== undefined) checkCompletion(request);
      return report(runtime, prepareReportVisual(request));
    }),
    progress: (request) => guarded(() => progress(runtime, request)),
    stop: (request) => guarded(async () => stop(runtime, { ...request, ticketId: await resolveTicketId(runtime.harness, request?.ticketId) })),
    retry: (request) => admit(async () => retry(runtime, { ...request, ticketId: await resolveTicketId(runtime.harness, request?.ticketId) })),
    // The server finishes accepted health probes before it closes the core.
    // A probe already in transit may arrive after the last drain count.
    read: <Q extends ReadQuery>(query: Q) => guarded(async () => read(runtime, query.kind === "ticket" ? { ...query, ticketId: await resolveTicketId(runtime.harness, query.ticketId) } : query), query.kind === "health"),
    entries: (query) => guarded(() => readEntries(runtime, query)),
    lookupReport: (query) => guarded(() => lookupReport(runtime, query)),
    watchEntries: (input, listener, partialListener, blockListener, activityListener) => guarded(() => watchEntries(runtime, input, listener, partialListener, blockListener, activityListener)),
    setAgent: (input) => admit(() => setAgent(runtime, input)),
    abortMain: () => guarded(() => abortMain(runtime)),
    jobs: () => guarded(() => listJobs(runtime)),
    killJob: (input) => guarded(() => killJob(runtime, input.jobId, "a person stopped it from the page")),
    dismissReceipt: (input) => guarded(() => dismissReceipt(runtime, input.messageId, input.by)),
    compact: (input) => admit(() => compact(runtime, input)),
    abortCompaction: (input) => guarded(() => abortCompaction(runtime, input)),
    clearMain: (input) => admit(() => clearMain(runtime, input)),
    withdraw: (input) => guarded(() => withdraw(runtime, input)),
    inbox: (action) => admit(() => inboxAction(runtime, action)),
  };
}
