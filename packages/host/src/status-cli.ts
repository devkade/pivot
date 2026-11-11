import { DEFAULT_TIME_ZONE } from "@pivot/extension-api";
import { loadPivotConfig } from "./config.ts";
import { STORAGE_PATH } from "./paths.ts";
import { formatStatus, readStatusOf, StatusError } from "./status.ts";

// The zone `status` prints times in. A settings file that cannot be read is not this command's job to report: the host's
// own check-config names the problem, and status still answers, in UTC, which is what it always did.
async function configuredTimeZone(): Promise<string> {
  try {
    return (await loadPivotConfig()).timeZone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

try {
  const timeZone = await configuredTimeZone();
  for (const line of formatStatus(await readStatusOf(STORAGE_PATH), STORAGE_PATH, timeZone)) console.log(line);
} catch (error) {
  if (!(error instanceof StatusError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = 1;
}
