import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launchdVars, pivotPaths, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "@pivot/host";
import { ConsoleLaunchdError, consoleLaunchdIdentityOf, withPivotHomeBlock } from "./launchd-identity.ts";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const TEMPLATE = join(REPO, "packages", "console", "launchd", "ai.pivot.console.plist.in");

function launchctl(args: readonly string[]): Promise<LaunchctlResult> {
  return new Promise((done) => {
    execFile("launchctl", [...args], (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 127) : 0;
      done({ code, stdout, stderr });
    });
  });
}

const paths = pivotPaths(process.env);
const defaultHome = process.env.PIVOT_HOME === undefined || process.env.PIVOT_HOME === "";

const identity = await (async () => {
  try {
    return await consoleLaunchdIdentityOf(paths, defaultHome, (path) => readFile(path, "utf8"));
  } catch (error) {
    if (!(error instanceof ConsoleLaunchdError)) throw error;
    console.error(`console launchd-cli: ${error.message}`);
    process.exit(2);
  }
})();

const plistPath = join(homedir(), "Library", "LaunchAgents", `${identity.label}.plist`);

const deps: LaunchdDeps = {
  label: identity.label,
  plistPath,
  logDir: identity.logDir,
  uid: process.getuid!(),
  vars: { ...launchdVars(process.env, process.execPath, REPO), LABEL: identity.label, LOG_DIR: identity.logDir },
  readTemplate: async () => withPivotHomeBlock(await readFile(TEMPLATE, "utf8"), identity.pivotHome),
  writeFile: (path, content) => writeFile(path, content, "utf8"),
  removeFile: (path) => rm(path, { force: true }),
  makeDir: async (path, mode) => {
    await mkdir(path, { recursive: true, mode });
  },
  launchctl,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

process.exitCode = await runLaunchdCommand(process.argv.slice(2), deps);
