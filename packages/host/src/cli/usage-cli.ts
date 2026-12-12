// `pnpm --filter @pivot/host run usage`: print the model usage this instance's telemetry recorded, read-only.
import { readStatusSettings, systemTimeZone } from "../config.ts";
import { STORAGE_PATH, TELEMETRY_PATH } from "../paths.ts";
import { formatUsage, readUsageOf } from "../usage.ts";

// `pnpm --filter @pivot/host run usage [--days N]`: read-only. Default: the last 7 days; `--days 0` reads everything kept.
const DEFAULT_DAYS = 7;
const at = process.argv.indexOf("--days");
const days = at >= 0 ? Number(process.argv[at + 1]) : DEFAULT_DAYS;
if (!Number.isInteger(days) || days < 0) {
  console.error("pivot: --days takes a whole number of days, 0 for everything");
  process.exit(2);
}
const asOf = Date.now();
const since = days === 0 ? 0 : asOf - days * 86_400_000;
const timeZone = await readStatusSettings().then((settings) => settings.timeZone, () => systemTimeZone());
try {
  for (const line of formatUsage(await readUsageOf(STORAGE_PATH, TELEMETRY_PATH, since), { timeZone, since, asOf })) console.log(line);
} catch (error) {
  console.error(`pivot: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
