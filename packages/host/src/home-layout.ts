import { access } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError } from "./config-error.ts";

// The command the errors name. It is the `migrate` script of @pivot/host; when the single `pivot` entry lands
// (.scratch/cli) it becomes `pivot migrate` and this string is the one line that changes.
export const MIGRATE_COMMAND = "pnpm --filter @pivot/host run migrate";

// Files the old layout kept in bot/ itself. Any of them means the home predates the role split, so the host
// would open fresh state beside its own database and read no prompt files; starting is refused instead (exit 78).
// agent/work/<id> is not on the list: a migrated home keeps it, because an existing Ticket holds its own stored cwd.
const LEGACY_BOT_FILES = ["pivot.sqlite", "telemetry.sqlite", "SOUL.md", "MAIN.md", "EXECUTOR.md"] as const;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function legacyFilesOf(botDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of LEGACY_BOT_FILES) {
    const path = join(botDir, name);
    if (await exists(path)) found.push(path);
  }
  return found;
}

function legacyLayoutError(files: readonly string[]): ConfigError {
  return new ConfigError(
    "layout",
    `this home uses the old layout (${files.join(", ")}); run \`${MIGRATE_COMMAND}\` to move its state to <PIVOT_HOME>/bot/state and its prompt text to one AGENTS.md per role`,
  );
}

// Called before anything opens a database or reads prompt files. A home of the old layout stops with exit 78 and the
// migration command, never quietly starting on empty state beside the database that holds the work.
export async function assertLayoutCurrent(botDir: string): Promise<void> {
  const files = await legacyFilesOf(botDir);
  if (files.length > 0) throw legacyLayoutError(files);
}
