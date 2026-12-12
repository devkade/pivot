// `pnpm --filter @pivot/host run migrate`: move an instance's home layout, or rewrite only the settings keys that moved.
import { parseArgs } from "node:util";
import { runMigrate } from "../migrate.ts";

// `pnpm --filter @pivot/host run migrate`: moves the home named by PIVOT_HOME (the default instance when it is unset).
// `--settings-only` rewrites the settings keys that moved or were removed and leaves the layout alone.
const { values } = parseArgs({ options: { "settings-only": { type: "boolean", default: false } } });
process.exitCode = await runMigrate({
  ...(values["settings-only"] === true ? { settingsOnly: true } : {}),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
});
