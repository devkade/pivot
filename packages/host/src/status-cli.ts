import { STORAGE_PATH } from "./paths.ts";
import { formatStatus, readStatusOf, StatusError } from "./status.ts";

try {
  for (const line of formatStatus(await readStatusOf(STORAGE_PATH), STORAGE_PATH)) console.log(line);
} catch (error) {
  if (!(error instanceof StatusError)) throw error;
  console.error(`pivot: ${error.message}`);
  process.exitCode = 1;
}
