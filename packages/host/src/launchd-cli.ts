import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchdVars, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "./launchd.ts";
import { AUTH_PATH, LAUNCH_AGENT_LABEL, LAUNCH_AGENT_PATH, LOG_DIR } from "./paths.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const TEMPLATE = join(REPO, "packages", "host", "launchd", "ai.pivot.bot.plist.in");

function launchctl(args: readonly string[]): Promise<LaunchctlResult> {
  return new Promise((done) => {
    execFile("launchctl", [...args], (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 127) : 0;
      done({ code, stdout, stderr });
    });
  });
}

const deps: LaunchdDeps = {
  label: LAUNCH_AGENT_LABEL,
  plistPath: LAUNCH_AGENT_PATH,
  logDir: LOG_DIR,
  authPath: AUTH_PATH,
  uid: process.getuid!(),
  vars: launchdVars(process.env, process.execPath, REPO),
  readTemplate: () => readFile(TEMPLATE, "utf8"),
  writeFile: (path, content) => writeFile(path, content, "utf8"),
  removeFile: (path) => rm(path, { force: true }),
  makeDir: async (path, mode) => {
    await mkdir(path, { recursive: true, mode });
  },
  authMode: async (path) => {
    try {
      return (await stat(path)).mode & 0o777;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  launchctl,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

if (process.env.PIVOT_HOME) {
  console.error("launchd-cli: PIVOT_HOME is set; only the default instance (~/.pivot) runs under launchd. Unset it.");
  process.exit(2);
}
process.exitCode = await runLaunchdCommand(process.argv.slice(2), deps);
