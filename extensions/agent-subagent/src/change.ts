import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GIT_TIMEOUT_MS = 5000;
const GIT_OUTPUT_BYTES = 1024 * 1024;
const MAX_LINES = 60;
const MAX_FILES = 40;
const MAX_DIFF_LINES = 400;
const SHORT_TREE = 12;

function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE"]) {
    if (!(name in extra)) delete env[name];
  }
  return env;
}

export function gitRaw(cwd: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}, limits: { timeout: number; maxBuffer: number } = { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_BYTES }): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["-C", cwd, ...args], { ...limits, encoding: "utf8", env: cleanEnv(extra) }, (error, stdout) => {
      resolve(error === null ? stdout : undefined);
    });
  });
}

export async function git(cwd: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}): Promise<string | undefined> {
  return (await gitRaw(cwd, args, extra))?.trimEnd();
}

function capped(text: string, max: number = MAX_LINES): string {
  const lines = text.split("\n");
  return lines.length <= max ? text : [...lines.slice(0, max), `... ${lines.length - max} more lines`].join("\n");
}

export async function snapshotTree(cwd: string): Promise<string | undefined> {
  if ((await git(cwd, ["rev-parse", "--is-inside-work-tree"])) !== "true") return undefined;
  let scratch: string | undefined;
  try {
    scratch = await mkdtemp(join(tmpdir(), "pivot-snapshot-"));
    const index = { GIT_INDEX_FILE: join(scratch, "index") };
    if ((await git(cwd, ["read-tree", "HEAD"], index)) === undefined) return undefined;
    if ((await git(cwd, ["add", "-A"], index)) === undefined) return undefined;
    const tree = await git(cwd, ["write-tree"], index);
    return tree === undefined || tree === "" ? undefined : tree;
  } catch {
    return undefined;
  } finally {
    if (scratch !== undefined) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function writesCover(writes: readonly string[], path: string): boolean {
  return writes.some((entry) => {
    const bare = entry.replace(/^\.\//, "").replace(/\/+$/, "");
    return path === bare || path.startsWith(`${bare}/`);
  });
}

export async function changedPaths(cwd: string, from: string, to: string): Promise<string[] | undefined> {
  if (from === to) return [];
  const out = await git(cwd, ["diff", "--name-only", "--no-renames", "-z", from, to]);
  if (out === undefined) return undefined;
  return out.split("\0").filter((path) => path !== "" && path !== ".pivot" && !path.startsWith(".pivot/"));
}

export async function sinceBlock(cwd: string, passed: string, now: string): Promise<string | undefined> {
  if (passed === now) return undefined;
  const [stat, diff] = await Promise.all([git(cwd, ["diff", "--stat", passed, now]), git(cwd, ["diff", "--no-ext-diff", "--no-color", passed, now])]);
  if (stat === undefined || diff === undefined) return undefined;
  return [
    `Since the last passing review (tree ${passed.slice(0, SHORT_TREE)}), the work changed:`,
    "",
    "git diff --stat:",
    capped(stat),
    "",
    "git diff:",
    capped(diff, MAX_DIFF_LINES),
    "",
    "The earlier review passed everything before this change. Start from this diff, re-check the criteria it can affect and any it touches, and say in notes which criteria you re-ran and which you carried over.",
  ].join("\n");
}

async function fileList(cwd: string): Promise<string> {
  try {
    const entries = (await readdir(cwd, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const shown = await Promise.all(
      entries.slice(0, MAX_FILES).map(async (entry) => {
        if (entry.isDirectory()) return `${entry.name}/`;
        try {
          return `${entry.name} ${(await stat(join(cwd, entry.name))).size} bytes`;
        } catch {
          return entry.name;
        }
      }),
    );
    const more = entries.length > MAX_FILES ? [`... ${entries.length - MAX_FILES} more entries`] : [];
    return [...shown, ...more].join("\n");
  } catch {
    return "";
  }
}

async function sinceBase(cwd: string, base: string): Promise<string | undefined> {
  const now = await snapshotTree(cwd);
  if (now === undefined || now === base) return undefined;
  const [head, status, names, stat, diff] = await Promise.all([
    git(cwd, ["log", "--oneline", "-1"]),
    git(cwd, ["status", "--short", "--untracked-files=all"]),
    git(cwd, ["diff", "--name-status", base, now]),
    git(cwd, ["diff", "--stat", base, now]),
    git(cwd, ["diff", "--no-ext-diff", "--no-color", base, now]),
  ]);
  if (status === undefined || names === undefined || stat === undefined || diff === undefined) return undefined;
  return [
    "The change, as git sees it in your working directory:",
    ...(head === undefined || head === "" ? [] : ["", `Head commit: ${head}`]),
    "",
    `The work changed these files since the session began (tree ${base.slice(0, SHORT_TREE)} to tree ${now.slice(0, SHORT_TREE)}), committed or not:`,
    capped(names),
    "",
    `git diff --stat ${base.slice(0, SHORT_TREE)} ${now.slice(0, SHORT_TREE)}:`,
    capped(stat),
    "",
    "git diff:",
    capped(diff, MAX_DIFF_LINES),
    "",
    "git status --short --untracked-files=all (what is not committed yet):",
    capped(status),
    "",
    `Read the diff above first. \`git diff ${base} ${now}\` prints all of it; the work's commits are in \`git log\`.`,
  ].join("\n");
}

export async function changeBlock(cwd: string, base?: string): Promise<string> {
  if (base !== undefined) {
    const block = await sinceBase(cwd, base);
    if (block !== undefined) return block;
  }
  if ((await git(cwd, ["rev-parse", "--is-inside-work-tree"])) === "true") {
    const [head, status, stat] = await Promise.all([
      git(cwd, ["log", "--oneline", "-1"]),
      git(cwd, ["status", "--short", "--untracked-files=all"]),
      git(cwd, ["diff", "--stat"]),
    ]);
    if (status !== undefined && stat !== undefined) {
      return [
        "The change, as git sees it in your working directory:",
        ...(head === undefined || head === "" ? [] : ["", `Head commit: ${head}`]),
        "",
        "git status --short --untracked-files=all:",
        capped(status),
        "",
        "git diff --stat:",
        capped(stat),
        "",
        "Read it with `git diff` and `git diff --stat` before anything else.",
      ].join("\n");
    }
  }
  const files = await fileList(cwd);
  return ["The work directory is not under version control. Compare the files with the input files the request names.", ...(files === "" ? [] : ["", files])].join("\n");
}
