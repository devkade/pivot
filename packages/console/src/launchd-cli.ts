import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchdVars, LOG_DIR, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "@pivot/host";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const TEMPLATE = join(REPO, "packages", "console", "launchd", "ai.pivot.console.plist.in");
const LABEL = "ai.pivot.console";
// Shares the bot's LOG_DIR (and its launchd-created mode): the console is a second LaunchAgent of the same prod
// instance, not a separate one, so its logs sit next to the bot's under the same directory.
const PLIST_PATH = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);

function launchctl(args: readonly string[]): Promise<LaunchctlResult> {
  return new Promise((done) => {
    execFile("launchctl", [...args], (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 127) : 0;
      done({ code, stdout, stderr });
    });
  });
}

const deps: LaunchdDeps = {
  label: LABEL,
  plistPath: PLIST_PATH,
  logDir: LOG_DIR,
  uid: process.getuid!(),
  vars: launchdVars(process.env, process.execPath, REPO),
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

if (process.env.PIVOT_HOME) {
  console.error("console launchd-cli: PIVOT_HOME is set; only the default instance (~/.pivot) runs the console under launchd. Unset it.");
  process.exit(2);
}
process.exitCode = await runLaunchdCommand(process.argv.slice(2), deps);
