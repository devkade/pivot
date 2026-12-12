// `pnpm --filter @pivot/host run check-config`: validate the settings file and the models offline, or exit CONFIG_EXIT_CODE.
import { checkConfig } from "../check-config.ts";
import { CONFIG_EXIT_CODE } from "../config.ts";

const lines = await checkConfig();
for (const line of lines) console.log(`${line.ok ? "ok  " : "FAIL"} ${line.text}`);
process.exitCode = lines.every((line) => line.ok) ? 0 : CONFIG_EXIT_CODE;
