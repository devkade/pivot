import { runMigrate } from "./migrate.ts";

// `npm run migrate -w @pivot/host`: moves the home named by PIVOT_HOME (the default instance when it is unset).
// A subcommand of the single `pivot` entry replaces this file's argv handling when .scratch/cli lands; runMigrate is the
// function it will call, so only the entry point changes.
process.exitCode = await runMigrate({
  log: (line) => console.log(line),
  error: (line) => console.error(line),
});
