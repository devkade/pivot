// Load each release's readers only for offline rehearsal and recovery.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Status from "../status.ts";

/** Read a snapshot with the previous release's own dependencies. */
export async function previousStatus(previous: string, path: string) {
  const reader: typeof Status = await import(pathToFileURL(join(previous, "packages/host/src/status.ts")).href);
  return reader.readStatusOf(path);
}

/** Load the candidate's offline readers together. */
export async function trialReaders() {
  const { inspectCopy } = await import("../status.ts");
  const { openTelemetry } = await import("../telemetry.ts");
  return { inspectCopy, openTelemetry };
}
