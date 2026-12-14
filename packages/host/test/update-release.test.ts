import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  availableUpdateId,
  createReleaseWatch,
  launchReleaseUpdate,
  newestPublishedRelease,
  releasePathsOf,
  type Command,
} from "../src/panels/update-release.ts";
import { updateOff } from "../src/panels/update-check.ts";

test("an idle panel exposes only an applicable update identity", () => {
  const state = { ...updateOff(), kind: "checkout", behind: 2, versions: { newest: { commit: "next" } }, prepare: { phase: "idle", at: 0, did: [], channel: "dev" } } as const;
  assert.equal(availableUpdateId(state), "next");
  assert.equal(availableUpdateId({ ...state, behind: 0 }), undefined);
  const release = { ...state, kind: "release", versions: { installed: { tag: "v1.0.0" }, newest: { tag: "v1.1.0" } } } as const;
  assert.equal(availableUpdateId(release), "v1.1.0");
  assert.equal(availableUpdateId({ ...release, versions: { ...release.versions, installed: { tag: "v1.2.0" } } }), undefined);
});

const dir = mkdtempSync(join(tmpdir(), "pivot-update-release-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const launcher = join(dir, "pivot");
const version = { tag: "v0.4.5", commit: "b".repeat(40), pin: "chosen", version: "0.4.5" };

test("the external selector must match this running installation and cache the answer", async () => {
  const calls: string[][] = [];
  const run: Command = async (name, args) => {
    calls.push([name, ...args]);
    return { ok: true, output: JSON.stringify({ ...version, root: dir }) };
  };
  const watch = createReleaseWatch({ run, launcher, root: dir });
  assert.deepEqual(await watch.read(), version);
  assert.deepEqual(await watch.read(), version);
  assert.deepEqual(calls, [[launcher, "check", "--json"]]);
  await assert.rejects(newestPublishedRelease(run, launcher, "elsewhere"), /설치 경로/);
  const home = join(dir, "home");
  assert.deepEqual(releasePathsOf({ env: {}, home }), { launcher: join(home, ".local/bin/pivot"), log: join(home, ".pivot/bot/state/logs/pivot-update.log") });
  assert.equal(releasePathsOf({ env: { PIVOT_LAUNCHER: launcher }, home }).launcher, launcher);
});

test("a managed release supplies its installation to launcher checks and updates", () => {
  const options = { env: {}, root: join(dir, "custom/releases/v1.2.3") };
  assert.equal(Reflect.get(releasePathsOf(options), "installDir"), join(dir, "custom"));
});

test("the standing error stays visible until the next check", async () => {
  let calls = 0;
  const run = async () => { calls++; return { ok: false, output: "gh: HTTP 502" }; };
  const watch = createReleaseWatch({ run, launcher, root: dir });
  await assert.rejects(watch.read(), /HTTP 502/);
  await assert.rejects(watch.read(), /HTTP 502/);
  assert.equal(calls, 1);
  watch.forget();
  await assert.rejects(watch.read(), /HTTP 502/);
  assert.equal(calls, 2);
});

test("the detached launcher must acknowledge ownership before the panel reports started", async () => {
  const log = join(dir, "pivot-update.log");
  const launch = () => launchReleaseUpdate({ launcher, log }, version.tag, version.pin, process.env);
  assert.equal((await launch()).result, "refused");
  writeFileSync(launcher, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.equal((await launch()).result, "refused");
  writeFileSync(launcher, '#!/bin/sh\necho "$@"\necho started >&3\n');
  assert.equal((await launch()).result, "started");
  assert.equal(readFileSync(log, "utf8").trim(), "update v0.4.5 --pin chosen");
});

test("a short-lived launcher can exit before its acknowledgement is read", async t => {
  const file = join(dir, "fast-launcher");
  writeFileSync(file, '#!/bin/sh\necho started >&3\n', { mode: 0o755 });
  const launches = channel("child_process");
  const order: string[] = [];
  const delayRead = (event: unknown) => {
    const child = (event as { process: ChildProcess }).process;
    child.once("spawn", () => {
      if (child.spawnfile !== file) return;
      const pipe = child.stdio[3];
      if (!pipe || !("pause" in pipe)) return;
      pipe.pause();
      pipe.once("data", () => order.push("ack"));
      child.once("exit", () => { order.push("exit"); pipe.resume(); });
    });
  };
  launches.subscribe(delayRead);
  t.after(() => { launches.unsubscribe(delayRead); });
  const reply = await launchReleaseUpdate({ launcher: file, log: join(dir, "fast.log") }, version.tag, version.pin, process.env);
  assert.equal(reply.result, "started");
  assert.deepEqual(order, ["exit", "ack"]);
});
