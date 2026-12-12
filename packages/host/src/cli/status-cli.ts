// `pnpm --filter @pivot/host run status`: print one offline block about this instance — tickets, store, server, tailnet.
import { readStatusSettings, systemTimeZone } from "../config.ts";
import { STORAGE_PATH } from "../paths.ts";
import { formatStatus, readStatusOf, StatusError, type StatusServer } from "../status.ts";

// The zone `status` prints times in, and whether the HTTP server runs. A settings file that cannot be read is not this
// command's job to report: the host's own check-config names the problem, and status still answers, on the machine's
// zone, the default an unset `timeZone` has too.
async function configured(): Promise<{ readonly timeZone: string; readonly server?: StatusServer }> {
  try {
    return await readStatusSettings();
  } catch {
    return { timeZone: systemTimeZone() };
  }
}

try {
  const { timeZone, server } = await configured();
  for (const line of formatStatus(await readStatusOf(STORAGE_PATH), STORAGE_PATH, timeZone, server)) console.log(line);
} catch (error) {
  if (!(error instanceof StatusError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = 1;
}
