import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { launchdVars, pivotPaths, renderPlist, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "@pivot/host";
import { ConsoleLaunchdError, consoleLaunchdIdentityOf, withPivotHomeBlock } from "../src/launchd-identity.ts";

const rawTemplate = await readFile(new URL("../launchd/ai.pivot.console.plist.in", import.meta.url), "utf8");
const dir = await mkdtemp(join(tmpdir(), "pivot-console-launchd-"));
after(() => rm(dir, { recursive: true, force: true }));

const baseVars = launchdVars({ HOME: "/Users/tester", PATH: "/usr/bin:/bin" }, "/opt/node/bin/node", "/repo/pivot");
const defaultLogDir = "/Users/tester/.pivot/bot/state/logs";
const defaultVars = { ...baseVars, LABEL: "ai.pivot.console", LOG_DIR: defaultLogDir };
const defaultTemplate = withPivotHomeBlock(rawTemplate, undefined);

function fakeDeps(overrides: Partial<LaunchdDeps> = {}) {
  const calls: string[][] = [];
  const files = new Map<string, string>();
  const deps: LaunchdDeps = {
    label: "ai.pivot.console",
    plistPath: join(dir, "ai.pivot.console.plist"),
    logDir: defaultLogDir,
    uid: 501,
    vars: defaultVars,
    readTemplate: async () => defaultTemplate,
    writeFile: async (path, content) => void files.set(path, content),
    removeFile: async (path) => void files.delete(path),
    makeDir: async () => {},
    launchctl: async (args): Promise<LaunchctlResult> => {
      calls.push([...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    log: () => {},
    error: () => {},
    ...overrides,
  };
  return { deps, calls, files };
}

test("the default home's rendered plist names the console's main.ts, its fixed label, and its log directory", () => {
  const rendered = renderPlist(defaultTemplate, defaultVars);
  assert.ok(rendered.includes("<string>/repo/pivot/packages/console/src/main.ts</string>"));
  assert.match(rendered, /<key>Label<\/key>\s*<string>ai\.pivot\.console<\/string>/);
  assert.ok(rendered.includes(`<string>${defaultLogDir}/console.out.log</string>`));
  assert.ok(rendered.includes(`<string>${defaultLogDir}/console.err.log</string>`));
  assert.ok(!rendered.includes("PIVOT_HOME"));
});

test("a non-default home's rendered plist carries its own label, PIVOT_HOME, and log directory", () => {
  const vars = { ...baseVars, LABEL: "ai.pivot.console.x-dev", LOG_DIR: "/Users/tester/.pivot-dev/bot/state/logs" };
  const template = withPivotHomeBlock(rawTemplate, "/Users/tester/.pivot-dev");
  const rendered = renderPlist(template, vars);
  assert.match(rendered, /<key>Label<\/key>\s*<string>ai\.pivot\.console\.x-dev<\/string>/);
  assert.match(rendered, /<key>PIVOT_HOME<\/key>\s*<string>\/Users\/tester\/\.pivot-dev<\/string>/);
  assert.ok(rendered.includes("/Users/tester/.pivot-dev/bot/state/logs/console.out.log"));
  assert.ok(rendered.includes("/Users/tester/.pivot-dev/bot/state/logs/console.err.log"));
});

test("the default home's rendered plist is byte for byte what it was before PIVOT_HOME support (same label, same ~/.pivot log paths, no PIVOT_HOME entry)", () => {
  const rendered = renderPlist(defaultTemplate, defaultVars);
  assert.equal(
    rendered,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key>",
      "  <string>ai.pivot.console</string>",
      "  <key>ProgramArguments</key>",
      "  <array>",
      "    <string>/opt/node/bin/node</string>",
      "    <string>/repo/pivot/packages/console/src/main.ts</string>",
      "  </array>",
      "  <key>WorkingDirectory</key>",
      "  <string>/repo/pivot</string>",
      "  <key>EnvironmentVariables</key>",
      "  <dict>",
      "    <key>HOME</key>",
      "    <string>/Users/tester</string>",
      "    <key>PATH</key>",
      "    <string>/opt/node/bin:/usr/bin:/bin</string>",
      "  </dict>",
      "  <key>RunAtLoad</key>",
      "  <true/>",
      "  <key>KeepAlive</key>",
      "  <dict>",
      "    <key>SuccessfulExit</key>",
      "    <false/>",
      "  </dict>",
      "  <key>ThrottleInterval</key>",
      "  <integer>10</integer>",
      "  <key>ExitTimeOut</key>",
      "  <integer>30</integer>",
      "  <key>ProcessType</key>",
      "  <string>Background</string>",
      "  <key>Umask</key>",
      "  <integer>63</integer>",
      "  <key>StandardOutPath</key>",
      "  <string>/Users/tester/.pivot/bot/state/logs/console.out.log</string>",
      "  <key>StandardErrorPath</key>",
      "  <string>/Users/tester/.pivot/bot/state/logs/console.err.log</string>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n"),
  );
});

test("install without --yes changes nothing and exits 2", async () => {
  const { deps, calls, files } = fakeDeps();
  assert.equal(await runLaunchdCommand(["install"], deps), 2);
  assert.equal(calls.length, 0);
  assert.equal(files.size, 0);
});

test("install --yes writes the plist with the console's main.ts path and the console label, then bootstraps and kickstarts it", async () => {
  const { deps, calls, files } = fakeDeps();
  assert.equal(await runLaunchdCommand(["install", "--yes"], deps), 0);
  assert.deepEqual(
    calls.filter((call) => call[0] === "bootstrap"),
    [["bootstrap", "gui/501", deps.plistPath]],
  );
  assert.deepEqual(calls.at(-1), ["kickstart", "-k", "gui/501/ai.pivot.console"]);
  const plist = files.get(deps.plistPath) ?? "";
  assert.match(plist, /<key>Label<\/key>\s*<string>ai\.pivot\.console<\/string>/);
  assert.ok(plist.includes("packages/console/src/main.ts"));
});

const plutil = "/usr/bin/plutil";
test("the default home's rendered plist passes plutil -lint", { skip: !existsSync(plutil) }, async () => {
  const path = join(dir, "lint-default.plist");
  await writeFile(path, renderPlist(defaultTemplate, defaultVars));
  await promisify(execFile)(plutil, ["-lint", path]);
});
test("a non-default home's rendered plist passes plutil -lint", { skip: !existsSync(plutil) }, async () => {
  const path = join(dir, "lint-dev.plist");
  const vars = { ...baseVars, LABEL: "ai.pivot.console.x-dev", LOG_DIR: "/Users/tester/.pivot-dev/bot/state/logs" };
  const template = withPivotHomeBlock(rawTemplate, "/Users/tester/.pivot-dev");
  await writeFile(path, renderPlist(template, vars));
  await promisify(execFile)(plutil, ["-lint", path]);
});

test("consoleLaunchdIdentityOf keeps the fixed label and ~/.pivot's log dir for the default home, no PIVOT_HOME", async () => {
  const paths = pivotPaths({}, "/Users/tester");
  const identity = await consoleLaunchdIdentityOf(paths, true, async () => {
    throw new Error("must not read a settings file for the default home");
  });
  assert.deepEqual(identity, { label: "ai.pivot.console", logDir: "/Users/tester/.pivot/bot/state/logs" });
});

test("consoleLaunchdIdentityOf names a non-default home after its own settings file's instance", async () => {
  const paths = pivotPaths({ PIVOT_HOME: "/Users/tester/.pivot-dev" }, "/Users/tester");
  const identity = await consoleLaunchdIdentityOf(paths, false, async () => JSON.stringify({ instance: "x-dev" }));
  assert.deepEqual(identity, { label: "ai.pivot.console.x-dev", logDir: "/Users/tester/.pivot-dev/bot/state/logs", pivotHome: "/Users/tester/.pivot-dev" });
});

test("consoleLaunchdIdentityOf refuses a non-default home with no settings file", async () => {
  const paths = pivotPaths({ PIVOT_HOME: "/Users/tester/.pivot-dev" }, "/Users/tester");
  await assert.rejects(
    consoleLaunchdIdentityOf(paths, false, async () => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }),
    ConsoleLaunchdError,
  );
});

test("consoleLaunchdIdentityOf refuses an instance with characters a launchd label cannot carry", async () => {
  const paths = pivotPaths({ PIVOT_HOME: "/Users/tester/.pivot-dev" }, "/Users/tester");
  await assert.rejects(
    consoleLaunchdIdentityOf(paths, false, async () => JSON.stringify({ instance: "Dev Instance!" })),
    ConsoleLaunchdError,
  );
});
