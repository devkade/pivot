import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { launchdVars, renderPlist, runLaunchdCommand, type LaunchctlResult, type LaunchdDeps } from "@pivot/host";

const template = await readFile(new URL("../launchd/ai.pivot.console.plist.in", import.meta.url), "utf8");
const dir = await mkdtemp(join(tmpdir(), "pivot-console-launchd-"));
after(() => rm(dir, { recursive: true, force: true }));

const vars = launchdVars({ HOME: "/Users/tester", PATH: "/usr/bin:/bin" }, "/opt/node/bin/node", "/repo/pivot");

function fakeDeps(overrides: Partial<LaunchdDeps> = {}) {
  const calls: string[][] = [];
  const files = new Map<string, string>();
  const deps: LaunchdDeps = {
    label: "ai.pivot.console",
    plistPath: join(dir, "ai.pivot.console.plist"),
    logDir: join(dir, "logs"),
    uid: 501,
    vars,
    readTemplate: async () => template,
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

test("the rendered plist names the console's main.ts and the console label", () => {
  const rendered = renderPlist(template, vars);
  assert.ok(rendered.includes("<string>/repo/pivot/packages/console/src/main.ts</string>"));
  assert.match(rendered, /<key>Label<\/key>\s*<string>ai\.pivot\.console<\/string>/);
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
test("the rendered plist passes plutil -lint", { skip: !existsSync(plutil) }, async () => {
  const path = join(dir, "lint.plist");
  await writeFile(path, renderPlist(template, vars));
  await promisify(execFile)(plutil, ["-lint", path]);
});
