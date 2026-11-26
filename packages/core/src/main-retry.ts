// allow-comment: a Main run ended by `model_error` leaves nothing scheduled (fixenv-r trial 14: Main idle 37 min); this continues it
import { setTimeout as delay } from "node:timers/promises";
import { LiveDoc, type EntryRecord, type LiveState } from "@earendil-works/pi-durable";
import { CTX } from "./ctx.ts";
import type { Runtime } from "./runtime-context.ts";

// allow-comment: past this many failures in a row Main waits for the next message, which starts a run of its own
export const MAIN_MAX_MODEL_ERRORS = 3;

// allow-comment: doubles per failure in a row (60/120/240 s); a wall-clock threshold outside any Ticket period
export const MAIN_MODEL_ERROR_BACKOFF_MS = 60_000;

// allow-comment: a test seam; the real one returns early when the core closes
export type MainRetrySleep = (ms: number, signal: AbortSignal) => Promise<void>;

const realSleep: MainRetrySleep = (ms, signal) => delay(ms, undefined, { signal, ref: false }).catch(() => undefined);

const lastEntryAt = (entries: readonly EntryRecord[]): number | undefined => {
  const message = entries.at(-1)?.model?.[0] as { readonly timestamp?: unknown } | undefined;
  return typeof message?.timestamp === "number" ? message.timestamp : undefined;
};

export function startMainRetry(rt: Runtime, sleep: MainRetrySleep = realSleep): { stop(): Promise<void> } {
  const closing = new AbortController();
  let errors = 0;
  let handled: number | undefined;
  let running: Promise<void> = Promise.resolve();
  let watch: { stop(): Promise<unknown> } | undefined;

  const consider = (live: LiveState | undefined, endedAt: number | undefined): void => {
    if (closing.signal.aborted || live?.run !== undefined) return;
    const failure = live?.runFailure;
    // allow-comment: idle with no failure on record means the newest run answered, so failures are no longer in a row
    if (failure === undefined) {
      errors = 0;
      return;
    }
    if (failure.reason !== "model_error" || failure.taskId === handled) return;
    handled = failure.taskId;
    const elapsed = endedAt === undefined ? 0 : Math.max(0, rt.now() - endedAt);
    // allow-comment: a failure older than the whole backoff (one found at boot after a long stop) is stale; the next message starts Main
    if (elapsed > MAIN_MODEL_ERROR_BACKOFF_MS * 2 ** MAIN_MAX_MODEL_ERRORS) return;
    errors += 1;
    if (errors > MAIN_MAX_MODEL_ERRORS) return;
    const wait = MAIN_MODEL_ERROR_BACKOFF_MS * 2 ** (errors - 1) - elapsed;
    running = running.then(async () => {
      if (wait > 0) await sleep(wait, closing.signal);
      if (closing.signal.aborted) return;
      // allow-comment: a message that arrived during the wait already started a run of its own
      const now = await rt.harness.snapshot(LiveDoc, rt.root.id, CTX);
      if (now?.run !== undefined || now?.runFailure?.taskId !== failure.taskId) return;
      try {
        await rt.root.submit({ type: "continue" }, CTX);
      } catch (error) {
        // allow-comment: busy again between the read and the submit, so that run answers instead
        rt.reportExtension(error);
      }
    });
  };

  const started = (async () => {
    const handle = await rt.root.watch(CTX, { min: 1, max: 1 });
    watch = handle;
    handle.start(async (call) => {
      if (call.kind === "value") consider(call.value.docs["pi.live"] as LiveState | undefined, lastEntryAt(call.value.entries));
    });
    consider(handle.value.docs["pi.live"] as LiveState | undefined, lastEntryAt(handle.value.entries));
  })().catch((error: unknown) => rt.reportExtension(error));

  return {
    async stop() {
      closing.abort();
      await started;
      await watch?.stop();
      await running;
    },
  };
}
