// The `main` channel of a release installation, against the command line it drives: which published release is read
// (the releases REST listing, because `gh release list` carries no assets), and how the launcher that deploys it is
// started — as a command and as a refusal. Nothing here reaches the network or a real installation.

import assert from "node:assert/strict";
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

/** One release as the REST listing answers it. */
const release = (tag: string, over: { readonly draft?: boolean; readonly prerelease?: boolean; readonly assets?: readonly string[] } = {}): unknown => ({
  tag_name: tag,
  draft: over.draft ?? false,
  prerelease: over.prerelease ?? false,
  assets: (over.assets ?? ["pivot-runtime.tar.gz", "pivot-release.json"]).map((name) => ({ name })),
});

/** A `gh` that answers one listing, and records what it was asked. */
function gh(answer: string, ok = true): Command & { readonly calls: string[][] } {
  const calls: string[][] = [];
  const command = (async (name: string, args: readonly string[]) => {
    calls.push([name, ...args]);
    return { ok, output: answer };
  }) as Command & { calls: string[][] };
  command.calls = calls;
  return command;
}

test("the newest published release is read from the releases listing, which carries the assets a deployment needs", async () => {
  const listing = JSON.stringify([release("v0.4.3"), release("v0.4.10"), release("v0.4.9", { prerelease: true }), release("v0.5.0", { assets: ["pivot-runtime.tar.gz"] })]);
  const command = gh(listing);
  const newest = await newestPublishedRelease(command);
  assert.deepEqual(newest, { version: "0.4.10", tag: "v0.4.10" }, "the highest stable tag that carries both files");
  assert.deepEqual(command.calls, [["gh", "api", "repos/devkade/pivot/releases?per_page=30"]], "the listing that answers assets, not `release list`");
});

test("a draft, a prerelease, a release missing a file and a tag that is not stable are each left out", async () => {
  const listing = JSON.stringify([release("v0.4.2", { draft: true }), release("v0.4.1", { prerelease: true }), release("v0.4.0", { assets: ["pivot-release.json"] }), release("nightly"), release("v0.3.9")]);
  assert.deepEqual(await newestPublishedRelease(gh(listing)), { version: "0.3.9", tag: "v0.3.9" });
  assert.equal(await newestPublishedRelease(gh(JSON.stringify([release("v0.4.0", { draft: true })]))), undefined, "nothing installable is no target");
});

test("a listing that fails is the error itself, and the standing read keeps saying so for the hour", async () => {
  const command = gh("gh: HTTP 502", false);
  await assert.rejects(newestPublishedRelease(command), /HTTP 502/);
  let asked = command.calls.length;
  const watch = createReleaseWatch({ gh: command, now: () => 1_000 });
  await assert.rejects(watch.read(), /HTTP 502/, "a page is told why nothing was compared, not shown an empty target");
  assert.equal(command.calls.length, asked + 1);
  asked = command.calls.length;
  await assert.rejects(watch.read(), /HTTP 502/, "the standing error is answered again inside the hour");
  assert.equal(command.calls.length, asked, "without reaching `gh` again");
  watch.forget();
  await assert.rejects(watch.read(), /HTTP 502/);
  assert.equal(command.calls.length, asked + 1, "and a forgotten read asks again");
});

test("a release installation adds the idle hour to the read, and names this instance's log", async () => {
  const command = gh(JSON.stringify([release("v0.4.5")]));
  const watch = createReleaseWatch({ gh: command, now: () => 1_000, everyMs: 60_000 });
  assert.deepEqual(await watch.read(), { version: "0.4.5", tag: "v0.4.5" });
  assert.deepEqual(await watch.read(), { version: "0.4.5", tag: "v0.4.5" });
  assert.equal(command.calls.length, 1, "one read an hour, however often the chip polls");

  const home = join(dir, "home");
  assert.deepEqual(releasePathsOf({ env: {}, home }), { launcher: join(home, ".local/bin/pivot"), log: join(home, ".pivot/bot/state/logs/pivot-update.log") });
  assert.equal(releasePathsOf({ env: {}, home, log: join(dir, "lab.log") }).log, join(dir, "lab.log"), "a lab home writes its own log");
  assert.equal(releasePathsOf({ env: { PIVOT_LAUNCHER: join(dir, "pivot") }, home }).launcher, join(dir, "pivot"), "a launcher named for the machine wins");
});

test("the launcher is started detached with its own log, and a launcher that is not there is refused in words", () => {
  const log = join(dir, "pivot-update.log");
  writeFileSync(log, "");
  const started: string[][] = [];
  const launcher = join(dir, "bin/pivot");
  const answer = launchReleaseUpdate({
    paths: { launcher, log },
    detach: (command, args) => {
      started.push([command, ...args]);
    },
    exists: () => true,
  });
  assert.deepEqual(answer, { result: "started", detail: log });
  assert.deepEqual(started, [[launcher, "update"]], "the one tool that stages, verifies and activates a release");

  const missing = launchReleaseUpdate({ paths: { launcher, log }, detach: () => undefined, exists: () => false });
  assert.equal(missing.result, "refused");
  assert.match(missing.detail ?? "", /릴리스 런처를 찾지 못했습니다/);
  assert.equal(readFileSync(log, "utf8"), "", "a refusal writes nothing to the tool's log");
});
