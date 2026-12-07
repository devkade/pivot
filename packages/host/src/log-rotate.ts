import { copyFile, rename, stat, truncate, unlink } from "node:fs/promises";

// The supervisor's log files (`pivot.out.log`, `pivot.err.log`) are launchd's StandardOutPath and StandardErrorPath, opened
// once by launchd and held for the life of the supervisor, so they cannot be renamed away from the writer. A file past
// `maxBytes` is copied to `<name>.1` (older copies shift up to `<name>.<keep>`, the oldest is dropped) and then truncated
// in place. launchd opens these files for append, so the next write lands at the new end. A writer that opened the file
// without append (a shell's `>`, not `>>`) would keep its old offset and leave a hole of zero bytes; start a supervisor by
// hand with `>>`. Lines written between the copy and the truncate (microseconds, the same window logrotate's copytruncate
// has) are lost; only a supervisor that wrote the files itself could close it.

export interface LogRotation {
  readonly maxBytes: number;
  readonly keep: number;
}

export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_KEEP = 5;
// The most rotated copies a setting may ask for; the files are named by number and every one is touched on a rotation.
export const LOG_KEEP_MAX = 100;

const isMissing = (error: unknown): boolean => (error as { code?: string } | null)?.code === "ENOENT";
// Absent is an answer; any other failure (permissions, I/O) is the caller's to report.
async function sizeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}
const exists = async (path: string): Promise<boolean> => (await sizeOf(path)) !== undefined;

/** Rotates `path` when it is larger than `maxBytes`; true when it did. A missing file is left alone. */
export async function rotateLog(path: string, rotation: LogRotation): Promise<boolean> {
  const size = await sizeOf(path);
  if (size === undefined || size <= rotation.maxBytes) return false;
  // Copies past `keep`, the last one included, go: a lowered `keep` leaves none of the older ones behind.
  for (let index = LOG_KEEP_MAX; index >= rotation.keep; index -= 1) if (await exists(`${path}.${index}`)) await unlink(`${path}.${index}`);
  for (let index = rotation.keep - 1; index >= 1; index -= 1) {
    if (await exists(`${path}.${index}`)) await rename(`${path}.${index}`, `${path}.${index + 1}`);
  }
  await copyFile(path, `${path}.1`);
  await truncate(path, 0);
  return true;
}

// `logs.maxBytes` and `logs.keep` from the settings file, read as plain JSON as the supervisor reads `server` (config.ts
// validates them for the child). Anything unreadable leaves the defaults.
export function logRotationOf(root: unknown): LogRotation {
  const logs = (root as { logs?: { maxBytes?: unknown; keep?: unknown } } | null)?.logs;
  const maxBytes = Number.isSafeInteger(logs?.maxBytes) && (logs?.maxBytes as number) > 0 ? (logs?.maxBytes as number) : LOG_MAX_BYTES;
  const keep = Number.isSafeInteger(logs?.keep) && (logs?.keep as number) >= 1 ? Math.min(logs?.keep as number, LOG_KEEP_MAX) : LOG_KEEP;
  return { maxBytes, keep };
}
