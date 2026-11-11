import { runMigrate } from "./migrate.ts";

// `npm run migrate -w @pivot/host`: moves the home named by PIVOT_HOME (the default instance when it is unset).
// `-- --settings-only` rewrites the settings keys that moved and nothing else, which is what a deploy runs while the
// service is still up.
// A subcommand of the single `pivot` entry replaces this file's argv handling when .scratch/cli lands; runMigrate is the
// function it will call, so only the entry point changes.
process.exitCode = await runMigrate({
  settingsOnly: process.argv.includes("--settings-only"),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
});
