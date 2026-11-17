import { parseArgs } from "node:util";
import { runMigrate } from "./migrate.ts";

// `npm run migrate -w @pivot/host`: moves the home named by PIVOT_HOME (the default instance when it is unset).
// `-- --settings-only` rewrites the settings keys that moved or were removed and leaves the layout alone.
// A subcommand of the single `pivot` entry replaces this file's argv handling when .scratch/cli lands; runMigrate is the
// function it will call, so only the entry point changes.
const { values } = parseArgs({ options: { "settings-only": { type: "boolean", default: false } } });
process.exitCode = await runMigrate({
  ...(values["settings-only"] === true ? { settingsOnly: true } : {}),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
});
