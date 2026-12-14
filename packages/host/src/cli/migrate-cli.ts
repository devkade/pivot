// `pnpm --filter @pivot/host run migrate`: move a home, rewrite settings, or approve a stopped checkout conversion.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runMigrate } from "../migrate.ts";
import { BOT_DIR } from "../paths.ts";
import { convertCheckout } from "../update/recovery.ts";

const { values } = parseArgs({ options: {
  "settings-only": { type: "boolean", default: false },
  "approve-migration": { type: "boolean" },
  "previous-checkout": { type: "string" },
} });
if (values["approve-migration"] || values["previous-checkout"] !== undefined) {
  if (values["settings-only"] || !values["approve-migration"] || !values["previous-checkout"] || process.env.PIVOT_CONFIG || process.env.PIVOT_AGENT_SESSION !== undefined) {
    throw new Error("stop the supervisor and use --approve-migration --previous-checkout <path> with the home’s own config outside an agent session");
  }
  const release = fileURLToPath(new URL("../../../../", import.meta.url));
  const previous = realpathSync(values["previous-checkout"]);
  if (realpathSync(release) === previous) throw new Error("retain a separate previous checkout for recovery");
  const backup = await convertCheckout(BOT_DIR, release, previous);
  console.log(`Converted offline. Keep ${backup} and ${previous}. Start the supervisor separately. Restoring loses later writes.`);
} else {
  process.exitCode = await runMigrate({
    ...(values["settings-only"] === true ? { settingsOnly: true } : {}),
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  });
}
