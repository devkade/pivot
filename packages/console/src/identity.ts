// Which Pivot this console is attached to, for the page to show (never left to the operator to infer from a URL or
// a port number, since two homes can sit on the same machine with no other visible difference).
import { homedir } from "node:os";
import type { PivotPaths } from "@pivot/host";

export interface ConsoleIdentity {
  readonly instance: string;
  readonly home: string;
  readonly defaultHome: boolean;
}

// `home` is PIVOT_HOME with the user's home directory collapsed to `~`, so the page reads the same shape for every
// operator account and never spells out the account name for no reason.
export function identityOf(paths: PivotPaths, instance: string, env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): ConsoleIdentity {
  const defaultHome = env.PIVOT_HOME === undefined || env.PIVOT_HOME === "";
  const display = paths.homeDir === home ? "~" : paths.homeDir.startsWith(`${home}/`) ? `~${paths.homeDir.slice(home.length)}` : paths.homeDir;
  return { instance, home: display, defaultHome };
}
