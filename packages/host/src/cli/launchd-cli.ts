// `pnpm --filter @pivot/host run launchd`: print, install or uninstall the macOS LaunchAgent, or read its status.
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchdVars, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "../launchd.ts";
import { LAUNCH_AGENT_LABEL, LAUNCH_AGENT_PATH, LOG_DIR } from "../paths.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const TEMPLATE = join(REPO, "packages", "host", "launchd", "ai.pivot.bot.plist.in");
const workingDirectory = process.env.PIVOT_LAUNCHD_DIR || REPO;
if (!isAbsolute(workingDirectory)) throw new Error("PIVOT_LAUNCHD_DIR must be absolute");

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
  uid: process.getuid!(),
  vars: { ...launchdVars(process.env, process.execPath, workingDirectory), LABEL: LAUNCH_AGENT_LABEL },
  readTemplate: () => readFile(TEMPLATE, "utf8"),
  writeFile: (path, content) => writeFile(path, content, "utf8"),
  removeFile: (path) => rm(path, { force: true }),
  makeDir: async (path, mode) => {
    await mkdir(path, { recursive: true, mode });
  },
  launchctl,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

if (process.env.PIVOT_HOME || process.env.PIVOT_CONFIG) {
  console.error("launchd-cli: unset PIVOT_HOME and PIVOT_CONFIG; only the default instance runs under launchd");
  process.exit(2);
}
process.exitCode = await runLaunchdCommand(process.argv.slice(2), deps);
