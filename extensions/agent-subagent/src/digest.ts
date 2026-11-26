import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join, relative } from "node:path";
import { GRAPH_FILE } from "@pivot/extension-api";
import { git, gitRaw } from "./change.ts";

// allow-comment: tools write these on their own (caches, settings, shell history); a pass must not hinge on them
// Names skipped at any depth among untracked files and in the plain walk; a tracked file is always in the digest.
export const DIGEST_SKIPPED: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".cache",
  ".config",
  ".local",
  ".npm",
  ".yarn",
  ".pnpm-store",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".ipython",
  ".jupyter",
  ".ipynb_checkpoints",
  ".bash_history",
  ".python_history",
  ".node_repl_history",
  ".lesshst",
  ".viminfo",
  ".wget-hsts",
]);
const PIVOT_DIR = ".pivot";
const LIST_LIMITS = { timeout: 30_000, maxBuffer: 256 * 1024 * 1024 };
const TRACKED_SKIPPED: ReadonlySet<string> = new Set([".git", "node_modules"]);

function kept(name: string, skipped: ReadonlySet<string>): boolean {
  return name !== "" && name !== PIVOT_DIR && !name.startsWith(`${PIVOT_DIR}/`) && !name.split("/").some((part) => skipped.has(part));
}

const sha = async (path: string): Promise<string> => createHash("sha256").update(await readFile(path)).digest("hex");

async function fileLine(root: string, name: string): Promise<string> {
  const path = join(root, name);
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return `x ${name}\n`;
    throw error;
  }
  if (info.isSymbolicLink()) return `l ${name} ${await readlink(path)}\n`;
  if (info.isFile()) return `f ${name} ${await sha(path)}\n`;
  return `d ${name}\n`;
}

async function gitDigest(root: string): Promise<string | undefined> {
  if ((await git(root, ["rev-parse", "--is-inside-work-tree"])) !== "true") return undefined;
  const tracked = await gitRaw(root, ["ls-files", "-c", "-z"], {}, LIST_LIMITS);
  const untracked = await gitRaw(root, ["ls-files", "-o", "--exclude-standard", "-z"], {}, LIST_LIMITS);
  if (tracked === undefined || untracked === undefined) return undefined;
  const names = new Set([...tracked.split("\0").filter((name) => kept(name, TRACKED_SKIPPED)), ...untracked.split("\0").filter((name) => kept(name, DIGEST_SKIPPED))]);
  if ((await lstat(join(root, GRAPH_FILE)).catch(() => undefined))?.isFile()) names.add(GRAPH_FILE);
  const hash = createHash("sha256");
  for (const name of [...names].sort()) hash.update(await fileLine(root, name));
  return hash.digest("hex");
}

export async function workDigest(root: string): Promise<string> {
  const viaGit = await gitDigest(root);
  if (viaGit !== undefined) return viaGit;
  const hash = createHash("sha256");
  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (DIGEST_SKIPPED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const name = relative(root, path);
      if (name === PIVOT_DIR && entry.isDirectory()) {
        const graph = join(root, GRAPH_FILE);
        if ((await readdir(path)).includes(relative(path, graph))) hash.update(`f ${GRAPH_FILE} ${await sha(graph)}\n`);
      } else if (entry.isDirectory()) {
        hash.update(`d ${name}\n`);
        await walk(path);
      } else if (entry.isSymbolicLink()) {
        hash.update(`l ${name} ${await readlink(path)}\n`);
      } else if (entry.isFile()) {
        hash.update(`f ${name} ${await sha(path)}\n`);
      }
    }
  };
  await walk(root);
  return hash.digest("hex");
}
