import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const GIT_TIMEOUT_MS = 5000;
const GIT_OUTPUT_BYTES = 1024 * 1024;
const MAX_LINES = 60;
const MAX_FILES = 40;

function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_NAMESPACE"]) delete env[name];
  return env;
}

function git(cwd: string, args: readonly string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_BYTES, encoding: "utf8", env: cleanEnv() }, (error, stdout) => {
      resolve(error === null ? stdout.trimEnd() : undefined);
    });
  });
}

function capped(text: string): string {
  const lines = text.split("\n");
  return lines.length <= MAX_LINES ? text : [...lines.slice(0, MAX_LINES), `... ${lines.length - MAX_LINES} more lines`].join("\n");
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

export async function changeBlock(cwd: string): Promise<string> {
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
