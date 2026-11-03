import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { launchdVars, renderPlist, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "../src/launchd.ts";
import { LOG_DIR } from "../src/paths.ts";

const template = await readFile(new URL("../launchd/ai.pivot.bot.plist.in", import.meta.url), "utf8");
const dir = await mkdtemp(join(tmpdir(), "pivot-launchd-"));
after(() => rm(dir, { recursive: true, force: true }));

const vars = launchdVars({ HOME: "/Users/tester", PATH: "/usr/bin:/bin" }, "/opt/node/bin/node", "/repo/pivot");

function fakeDeps(overrides: Partial<LaunchdDeps> = {}) {
  const calls: string[][] = [];
  const lines: string[] = [];
  const errors: string[] = [];
  const files = new Map<string, string>();
  const deps: LaunchdDeps = {
    label: "ai.pivot.bot",
    plistPath: join(dir, "ai.pivot.bot.plist"),
    logDir: join(dir, "logs"),
    authPath: join(dir, "auth.json"),
    uid: 501,
    vars,
    readTemplate: async () => template,
    writeFile: async (path, content) => void files.set(path, content),
    removeFile: async (path) => void files.delete(path),
    makeDir: async () => {},
    authMode: async () => 0o600,
    launchctl: async (args): Promise<LaunchctlResult> => {
      calls.push([...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    log: (line) => void lines.push(line),
    error: (line) => void errors.push(line),
    ...overrides,
  };
  return { deps, calls, lines, errors, files };
}

test("renderPlist leaves no token unreplaced and rejects a token without a value", () => {
  const rendered = renderPlist(template, vars);
  assert.equal(/@[A-Z_]+@/.test(rendered), false);
  assert.ok(rendered.includes("<string>/opt/node/bin/node</string>"));
  assert.throws(() => renderPlist("<string>@NOPE@</string>", vars), /@NOPE@/);
});

test("KeepAlive restarts only on an unsuccessful exit", () => {
  const rendered = renderPlist(template, vars);
  assert.match(rendered, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
});

test("the log paths sit under LOG_DIR", () => {
  const rendered = renderPlist(template, launchdVars({ HOME: homedir(), PATH: "/usr/bin" }, "/opt/node/bin/node", "/repo/pivot"));
  assert.ok(rendered.includes(`<string>${join(LOG_DIR, "pivot.out.log")}</string>`));
  assert.ok(rendered.includes(`<string>${join(LOG_DIR, "pivot.err.log")}</string>`));
});

test("install without --yes changes nothing and exits 2", async () => {
  const { deps, calls, files } = fakeDeps();
  assert.equal(await runLaunchdCommand(["install"], deps), 2);
  assert.equal(calls.length, 0);
  assert.equal(files.size, 0);
});

test("install --yes writes the plist and bootstraps it once, then kickstarts it", async () => {
  const { deps, calls, files } = fakeDeps();
  assert.equal(await runLaunchdCommand(["install", "--yes"], deps), 0);
  assert.deepEqual(
    calls.filter((call) => call[0] === "bootstrap"),
    [["bootstrap", "gui/501", deps.plistPath]],
  );
  assert.deepEqual(calls.at(-1), ["kickstart", "-k", "gui/501/ai.pivot.bot"]);
  assert.match(files.get(deps.plistPath) ?? "", /<string>ai\.pivot\.bot<\/string>/);
});

test("install refuses when the credential file is missing", async () => {
  const { deps, calls } = fakeDeps({ authMode: async () => undefined });
  assert.equal(await runLaunchdCommand(["install", "--yes"], deps), 1);
  assert.equal(calls.length, 0);
});

const plutil = "/usr/bin/plutil";
test("the rendered plist passes plutil -lint", { skip: !existsSync(plutil) }, async () => {
  const path = join(dir, "lint.plist");
  await writeFile(path, renderPlist(template, vars));
  await promisify(execFile)(plutil, ["-lint", path]);
});
