// A stable console token, persisted next to the console's other state. Under launchd the process restarts
// silently; a token regenerated on every start would break every saved phone URL, so this file is the one source
// of truth for it across restarts.
import { randomBytes } from "node:crypto";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";

const TOKEN_MODE = 0o600;
// randomBytes(24).toString("hex") is always exactly 48 lowercase hex characters; anything else on disk is either
// a hand-edited file or a half-written one from a crash, and gets replaced rather than trusted.
const TOKEN_RE = /^[0-9a-f]{48}$/;

async function readExistingToken(path: string): Promise<string | undefined> {
  let mode: number;
  try {
    mode = (await stat(path)).mode & 0o777;
  } catch {
    return undefined;
  }
  if (mode !== TOKEN_MODE) return undefined;
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  return TOKEN_RE.test(content) ? content : undefined;
}

// Reads the token at `path`, or creates one. mkdir of the parent directory is the caller's job (stateDirOf already
// exists by the time the console starts).
export async function loadOrCreateToken(path: string): Promise<string> {
  const existing = await readExistingToken(path);
  if (existing !== undefined) return existing;
  const token = randomBytes(24).toString("hex");
  // writeFile's mode option only applies when it creates the file; an existing file with looser permissions (the
  // "other permissions" case this regenerates for) keeps its old mode unless chmod is called explicitly.
  await writeFile(path, token, { mode: TOKEN_MODE });
  await chmod(path, TOKEN_MODE);
  return token;
}
