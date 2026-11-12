import { homedir } from "node:os";
import type { PivotPaths } from "../paths.ts";
import type { ServerIdentity } from "./handle.ts";

// Which Pivot a client is talking to, for the page to show: two homes can sit on one machine with no other visible
// difference than a port number. `home` is PIVOT_HOME with the user's home directory collapsed to `~`, so the page
// reads the same shape for every account and spells out no account name.
export function serverIdentityOf(
  paths: PivotPaths,
  instance: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  home: string = homedir(),
): ServerIdentity {
  const defaultHome = env.PIVOT_HOME === undefined || env.PIVOT_HOME === "";
  const display = paths.homeDir === home ? "~" : paths.homeDir.startsWith(`${home}/`) ? `~${paths.homeDir.slice(home.length)}` : paths.homeDir;
  return { instance, home: display, defaultHome };
}
