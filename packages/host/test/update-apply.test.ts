// The update a person asked for, against real git: a clone and a bare remote beside it, so the pull, the install it is
// owed, the page build and the restart each run the way they do on a checkout. The commands are fakes, so no test installs
// anything or builds a page; what they were asked to run is the evidence.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { statSync, copyFileSync, readFileSync, readdirSync, symlinkSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { definePivotExtensionFacet } from "@pivot/extension-api/chord";
import { createFakeExecutor, createFakeMessenger, waitUntil } from "@pivot/extension-api/testing";
import { startPivotHost } from "../src/assemble.ts";
import { busy } from "../src/update/busy.ts";
import { fauxModels, say, scripted } from "./kit.ts";
import { ACTIVE_PAGE, matchesPage, PAGE_FILES } from "../src/console-page.ts";
import { stageRoot } from "../src/update/journal.ts";
import { interruptUpdate, readRequest, saveRequest } from "../src/update/request.ts";
import { checkCandidate, loadCandidate, publishVerified, verifiedPage } from "../src/update/stage.ts";
import { createUpdatePanel, holdAt, type Runner, type UpdatePanel, type UpdateReply } from "../src/panels/update-apply.ts";
import { gitIn, type UpdateState } from "../src/panels/update-check.ts";
import { activateDev } from "../src/update/activate.ts";

// This file runs in its own process, so the GIT_* variables a commit hook sets can be dropped once, here.
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pivot-update-apply-")));
after(() => rmSync(dir, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const LOCK = (extra = ""): string => `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n\n    dependencies:\n\n      fast-check:\n        specifier: 4.11.0\n        version: 4.11.0\n${extra}`;

function commit(cwd: string, subject: string, files: Readonly<Record<string, string>>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), body);
  }
  git(cwd, "add", "--", ...Object.keys(files));
  git(cwd, "commit", "-qm", subject);
}

test("child replacement ends an orphaned preparation but preserves the supervisor transfer", async () => {
  const { root } = world();
  const request = { requestId: randomUUID(), at: Date.now(), base: "a", target: "b", safe: "a" };
  for (const stage of ["checking", "waiting", "handover"] as const) {
    await saveRequest(root, { ...request, stage });
    await interruptUpdate(root, "child");
    assert.equal((await readRequest(root))?.stage, "failed", `the child exited before sending ${stage} to the supervisor`);
  }
  await saveRequest(root, { ...request, stage: "verifying" });
  await interruptUpdate(root, "child");
  assert.equal((await readRequest(root))?.stage, "verifying");
});

for (const cancel of [true, false]) test(`dev approval is pinned through reconnect and ${cancel ? "deferral" : "remote movement"}`, async () => {
  const { root, clone, seed } = world();
  const marker = join(root, "hold");
  const devRoot = await stageRoot(marker);
  const swaps: string[] = [];
  let working = true;
  const one = createUpdatePanel({ root: clone, devRoot, hold: holdAt(marker), everyMs: 20,
    busy: async () => working ? "Ticket 2건" : undefined, swap(reason) { swaps.push(reason); return true; } });
  const base = git(clone, "rev-parse", "HEAD");
  commit(seed, "docs", { "README.md": "next" });
  git(seed, "push", "origin", "dev");
  assert.equal((await one.read()).behind, 0);
  await one.act({ kind: "check-dev" });
  const action = { kind: "dev-v2", requestId: randomUUID(), base, target: git(seed, "rev-parse", "HEAD") } as const;
  assert.equal((await one.act(action)).result, "started");
  assert.equal((await one.act(action)).result, "started");
  assert.equal((await one.act({ ...action, requestId: randomUUID() })).result, "refused");
  await waitUntil(async () => (await one.read(action.requestId)).request?.stage === "waiting", "approved job waits for work", { ms: 20000 });
  assert.equal((await one.read()).request?.waiting, "Ticket 2건");
  assert.equal((await one.act({ kind: "cancel", requestId: randomUUID() })).result, "refused");
  if (cancel) await one.act({ kind: "cancel", requestId: action.requestId });
  else {
    commit(seed, "newer", { "README.md": "changed again" });
    git(seed, "push", "origin", "dev");
  }
  working = false;
  await waitUntil(async () => (await one.read()).request?.stage === (cancel ? "canceled" : "failed"), "intent ends without handover", { ms: 20000 });
  assert.equal(git(clone, "rev-parse", "HEAD"), base);
  assert.deepEqual(swaps, []);
  assert.equal(existsSync(marker), false);
  await one.close();
});

for (const race of [false, true]) test(`the checkout advances only after public verification, concurrent edit=${race}`, async () => {
  const { root, clone, seed } = world();
  const marker = join(root, "hold");
  const devRoot = await stageRoot(marker);
  const sent = Promise.withResolvers<string>();
  const one = createUpdatePanel({ root: clone, devRoot, hold: holdAt(marker), busy: async () => undefined,
    swap(reason) { sent.resolve(reason); return true; } });
  const base = git(clone, "rev-parse", "HEAD");
  commit(seed, "docs", { "README.md": "next" });
  git(seed, "push", "origin", "dev");
  await one.act({ kind: "check-dev" });
  const target = git(seed, "rev-parse", "HEAD");
  const requestId = randomUUID();
  await one.act({ kind: "dev-v2", requestId, base, target });
  const events: string[] = [];
  const activate = activateDev({ git: gitIn(clone), root: devRoot, live: () => clone, paused: () => false,
    exclusive: async () => {}, checks: async () => { throw new Error("docs need no build"); }, activated: () => events.push("switched"),
    async advance(_, sha) { events.push("advance"); git(clone, "merge", "--ff-only", sha); } });
  await activate(await sent.promise, async (gate, restart, reload) => {
    await interruptUpdate(devRoot, "child");
    assert.equal((await readRequest(devRoot))?.stage, "handover", "a respawn cannot withdraw a supervisor claim");
    events.push(`${restart}/${reload}/${git(clone, "rev-parse", "HEAD")}`);
    await gate.publish?.(() => true);
    await gate.verify?.();
    events.push((await one.read(requestId)).request?.stage ?? "missing");
    if (race) writeFileSync(join(clone, "README.md"), "user edit");
    return { generation: 7, switched: false };
  });
  assert.deepEqual(events, [`false/false/${base}`, "verifying", ...(race ? [] : ["advance"])]);
  assert.equal(git(clone, "rev-parse", "HEAD"), race ? base : target);
  assert.equal(readFileSync(join(clone, "README.md"), "utf8"), race ? "user edit" : "next");
  const result = (await one.read(requestId)).request;
  assert.equal(result?.generation, 7);
  assert.equal(result?.stage, race ? "failed" : "complete");
  await one.close();
});

let counter = 0;
/** A bare remote with a seed checkout pushing to it, and a clone that owes neither an install nor a build. */
function world() {
  const root = join(dir, `w${counter++}`);
  const seed = join(root, "seed");
  const remote = join(root, "remote.git");
  const clone = join(root, "clone");
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "-b", "dev");
  commit(seed, "one", {
    "README.md": "v1\n",
    "package.json": `${JSON.stringify({ name: "pivot", version: "0.4.3" }, null, 2)}\n`,
    "pnpm-lock.yaml": LOCK(),
    "CHANGELOG.md": "# Changelog\n\n## Unreleased\n\n- 기존 항목\n",
    ".gitignore": "node_modules/\npackages/console/dist/\n",
  });
  execFileSync("git", ["clone", "-q", "--bare", seed, remote], { stdio: "ignore" });
  execFileSync("git", ["clone", "-q", remote, clone], { stdio: "ignore" });
  git(seed, "remote", "add", "origin", remote);
  mkdirSync(join(clone, "node_modules/.pnpm"), { recursive: true });
  writeFileSync(join(clone, "node_modules/.pnpm/lock.yaml"), LOCK());
  const page = join(clone, "packages/console/dist/app.js");
  mkdirSync(dirname(page), { recursive: true });
  writeFileSync(page, "console.log('page')\n");
  return { root, seed, remote, clone };
}

/** A panel over one clone, with the commands, the hold marker, the swap and the work it waits for all recorded. */
function panel(
  clone: string,
  over: {
    readonly run?: Runner;
    readonly build?: () => Promise<{ ok: boolean; output: string }>;
    readonly swap?: (reason: string) => boolean;
    readonly busy?: () => Promise<string | undefined>;
    readonly channel?: "auto" | "dev" | "main";
    readonly running?: { version: string; commit: string; startedAt: number };
  } = {},
): { panel: UpdatePanel; commands: string[][]; builds: () => number; swaps: string[]; hold: string } {
  const commands: string[][] = [];
  let builds = 0;
  const swaps: string[] = [];
  // Outside the checkout: a marker inside it would make the tree dirty, which no apply accepts.
  const hold = join(dir, `hold-${counter++}`);
  const created = createUpdatePanel({
    root: clone,
    ...(over.channel === undefined ? {} : { channel: over.channel }),
    ...(over.running === undefined ? {} : { running: over.running }),
    async run(command, args) {
      commands.push([command, ...args]);
      const repo = args[1]!;
      assert.notEqual(repo, clone);
      const result = await over.run?.(command, args);
      if (result && !result.ok) return result;
      mkdirSync(join(repo, "node_modules/.pnpm"), { recursive: true });
      copyFileSync(join(repo, "pnpm-lock.yaml"), join(repo, "node_modules/.pnpm/lock.yaml"));
      mkdirSync(join(repo, "node_modules/vite"));
      writeFileSync(join(repo, "node_modules/vite/package.json"), "{}");
      return { ok: true, output: "" };
    },
    async build(repo) {
      builds += 1;
      const result = await over.build?.();
      if (result && !result.ok) return result;
      const dir = mkdtempSync(join(repo, "packages/console/.dist-next-"));
      for (const file of PAGE_FILES) writeFileSync(join(dir, file), file);
      return { ok: true, dir, output: "" };
    },
    hold: holdAt(hold),
    swap:
      over.swap ??
      ((reason) => {
        swaps.push(reason);
        return true;
      }),
    busy: over.busy ?? (async () => undefined),
    everyMs: 1,
    delay: async () => undefined,
  });
  return { panel: created, commands, builds: () => builds, swaps, hold };
}

/** Wait until the background apply settled, the way the console's poll does, and its lock is released. */
async function settled(one: UpdatePanel): Promise<UpdateState> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const state = await one.read();
    if (state.prepare?.phase !== "preparing") {
      // The phase is written before the finally releases the clone lock; a press in that window is refused as busy.
      await new Promise((done) => setTimeout(done, 25));
      return state;
    }
    await new Promise((done) => setTimeout(done, 5));
  }
  throw new Error("the apply never settled");
}

test("an apply isolates the approved commit, dependencies and page until a safe activation is available", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", {
    "pnpm-lock.yaml": LOCK("      zod:\n        specifier: 4.0.0\n        version: 4.0.0\n"),
    "packages/console/src/app.tsx": "export const app = 2;\n",
    "packages/core/src/api.ts": "export const api = 2;\n",
  });
  git(seed, "push", "-q", "origin", "dev");
  const before = git(clone, "rev-parse", "HEAD");
  const one = panel(clone);

  const answer: UpdateReply = await one.panel.act(approval(await one.panel.read()));
  assert.equal(answer.result, "started");
  const state = await settled(one.panel);
  assert.equal(state.prepare?.phase, "prepared");
  assert.deepEqual(state.prepare?.did, ["deps", "console"], "the install, then the page's build");
  const repo = one.commands[0]![2]!;
  assert.deepEqual(one.commands, [["pnpm", "--dir", repo, "install", "--frozen-lockfile"]]);
  assert.equal(one.builds(), 1);
  assert.equal(git(repo, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD"));
  assert.equal(git(clone, "rev-parse", "HEAD"), before);
  assert.equal(readFileSync(join(clone, "node_modules/.pnpm/lock.yaml"), "utf8"), LOCK());
  assert.equal((await one.panel.act({ kind: "restart", when: "now" })).result, "refused");
  assert.deepEqual(one.swaps, []);
  assert.ok(existsSync(one.hold));
  assert.equal((await one.panel.read()).behind, 1);
  await one.panel.act({ kind: "cancel" });
  assert.equal(existsSync(repo), false);
});

function approval(state: UpdateState) {
  const base = state.versions.installed?.commit;
  const target = state.versions.newest?.commit;
  assert.ok(base && target);
  return { kind: "apply", base, target } as const;
}

test("a second tab cannot approve its newer target for a stale tab", async () => {
  const { seed, clone } = world();
  let now = Date.now();
  const one = createUpdatePanel({ root: clone, now: () => now });
  commit(seed, "first", { "docs/one.md": "one" });
  git(seed, "push", "-q", "origin", "dev");
  const first = approval(await one.read());
  commit(seed, "second", { "docs/two.md": "two" });
  git(seed, "push", "-q", "origin", "dev");
  now += 2 * 60 * 60_000;
  const second = approval(await one.read());
  assert.notEqual(first.target, second.target);
  assert.equal((await one.act(first)).result, "refused");
  assert.equal((await one.act({ kind: "apply" })).result, "refused");
  const staleBase = { ...second, base: first.target };
  assert.equal((await one.act(staleBase)).result, "refused");
  assert.equal(git(clone, "rev-parse", "HEAD"), first.base);
  assert.equal((await one.act(second)).result, "started");
  assert.equal((await settled(one)).prepare?.phase, "prepared");
  assert.equal(git(clone, "rev-parse", "HEAD"), second.base);
  assert.equal((await one.read()).prepare?.to, second.target);
});

test("a count that expires during the press cannot replace the displayed target", async () => {
  const { seed, clone } = world();
  let now = Date.now();
  const one = createUpdatePanel({ root: clone, now: () => now });
  const before = git(clone, "rev-parse", "HEAD");
  commit(seed, "seen", { "docs/one.md": "one" });
  git(seed, "push", "-q", "origin", "dev");
  const displayed = approval(await one.read());
  commit(seed, "unseen", { "docs/two.md": "two" });
  git(seed, "push", "-q", "origin", "dev");
  now += 2 * 60 * 60_000;
  assert.equal((await one.act(displayed)).result, "refused");
  assert.equal(git(clone, "rev-parse", "HEAD"), before);
  assert.equal((await one.read()).behind, 2);
});

test("a newer origin tip during preparation is not the commit the person approved", async () => {
  const { seed, clone } = world();
  commit(seed, "approved", { "docs/one.md": "one" });
  git(seed, "push", "-q", "origin", "dev");
  const one = panel(clone);
  const before = git(clone, "rev-parse", "HEAD");
  assert.equal((await one.panel.read()).behind, 1);
  commit(seed, "later", { "docs/two.md": "two" });
  git(seed, "push", "-q", "origin", "dev");
  assert.equal((await one.panel.act(approval(await one.panel.read()))).result, "started");
  const state = await settled(one.panel);
  assert.equal(state.prepare?.phase, "failed");
  assert.equal(git(clone, "rev-parse", "HEAD"), before);
  assert.equal(state.behind, 2);
  assert.equal(existsSync(one.hold), false);
});

test("a press on a checkout that owes nothing answers current and runs no command", async () => {
  const { clone } = world();
  const one = panel(clone);
  assert.deepEqual(await one.panel.act(approval(await one.panel.read())), { result: "current" });
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(one.commands, []);
  assert.equal(one.builds(), 0);
});

test("a database hold is refused with its block and the paths behind it", async () => {
  const { seed, clone } = world();
  commit(seed, "storage", { "packages/host/src/storage.ts": "export const schema = 3;\n" });
  git(seed, "push", "-q", "origin", "dev");
  const one = panel(clone);
  const state = await one.panel.read();
  assert.equal(state.block, "schema");
  assert.deepEqual(state.planHolds, [{ block: "schema", paths: ["packages/host/src/storage.ts"] }]);
  const refused = await one.panel.act(approval(state));
  assert.equal(refused.result, "refused");
  assert.match(refused.detail ?? "", /단방향 DB/);
  assert.match(refused.detail ?? "", /schema: packages\/host\/src\/storage\.ts/);
  assert.equal(git(clone, "rev-parse", "HEAD"), state.versions.installed?.commit, "and moves nothing");
});

test("a blocked tree is refused in words, before any git runs", async () => {
  const { seed, clone } = world();
  commit(seed, "저쪽", { "packages/core/src/api.ts": "export const api = 1;\n" });
  git(seed, "push", "-q", "origin", "dev");
  writeFileSync(join(clone, "README.md"), "edited by hand\n");
  const one = panel(clone);
  const refused = await one.panel.act(approval(await one.panel.read()));
  assert.equal(refused.result, "refused");
  assert.match(refused.detail ?? "", /커밋하지 않은 변경/);
  assert.equal(existsSync(one.hold), false, "a refused press writes no marker");
  assert.equal(git(clone, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD~1"), "and moves nothing");
});

test("a failing install is reported with its own words, the checkout stays on its original commit, and the next press can retry", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", {
    "pnpm-lock.yaml": LOCK("      zod:\n        specifier: 4.0.0\n        version: 4.0.0\n"),
    "packages/core/src/api.ts": "export const api = 2;\n",
  });
  git(seed, "push", "-q", "origin", "dev");
  let failing = true;
  const one = panel(clone, {
    run: async () => (failing ? { ok: false, output: "ERR_PNPM_OUTDATED_LOCKFILE" } : { ok: true, output: "" }),
  });
  await one.panel.act(approval(await one.panel.read()));
  const failed = await settled(one.panel);
  assert.equal(failed.prepare?.phase, "failed");
  assert.match(failed.prepare?.error ?? "", /pnpm install 실패[\s\S]*ERR_PNPM_OUTDATED_LOCKFILE/);
  assert.equal(existsSync(one.hold), false);
  assert.deepEqual(one.swaps, []);
  assert.equal(git(clone, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD~1"));

  failing = false;
  assert.equal((await one.panel.act(approval(await one.panel.read()))).result, "started", "a failed update is retried, not stuck");
  assert.equal((await settled(one.panel)).prepare?.phase, "prepared");
});

test("a restart now clears the marker and asks the supervisor, and a queued one waits for the work to end", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", { "packages/core/src/api.ts": "export const api = 2;\n" });
  git(seed, "push", "-q", "origin", "dev");
  let working = true;
  const one = panel(clone, { busy: async () => (working ? "작업 중인 Ticket 1개" : undefined) });
  await one.panel.act(approval(await one.panel.read()));
  await settled(one.panel);

  const queued = await one.panel.act({ kind: "restart", when: "after-work" });
  assert.equal(queued.result, "queued");
  assert.equal(queued.detail, "작업 중인 Ticket 1개", "what the restart waits for is said");
  assert.ok(existsSync(one.hold), "the marker stays while the work runs");
  assert.deepEqual(one.swaps, []);
  const waiting = await one.panel.read();
  assert.equal(waiting.prepare?.restart?.when, "after-work");
  assert.equal(waiting.prepare?.restart?.waiting, "작업 중인 Ticket 1개");

  working = false;
  for (let attempt = 0; attempt < 200 && one.swaps.length === 0; attempt += 1) await new Promise((done) => setTimeout(done, 5));
  assert.equal(one.swaps.length, 1, "once nothing runs, the supervisor is asked for the new process");
  assert.match(one.swaps[0] ?? "", /^update /);
  assert.equal(existsSync(one.hold), false, "the marker goes before the swap, or the supervisor would refuse it");
  await one.panel.close();
});

test("a restart now asks at once, and cancel puts the prepared update aside without touching the tree", async () => {
  const { seed, clone } = world();
  const booted = git(clone, "rev-parse", "HEAD");
  commit(seed, "두 번째", { "packages/core/src/api.ts": "export const api = 2;\n" });
  git(seed, "push", "-q", "origin", "dev");
  const one = panel(clone, { running: { version: "0.4.3", commit: booted, startedAt: 0 } });
  await one.panel.act(approval(await one.panel.read()));
  await settled(one.panel);
  const head = git(clone, "rev-parse", "HEAD");

  const canceled = await one.panel.act({ kind: "cancel" });
  assert.deepEqual(canceled, { result: "canceled" });
  assert.equal(existsSync(one.hold), false, "the supervisor may apply changes again");
  assert.equal(head, booted);
  assert.equal(git(clone, "rev-parse", "HEAD"), booted);
  assert.equal((await one.panel.act({ kind: "restart", when: "now" })).result, "refused");
});

test("without a supervisor a restart is refused in words, and with one it is asked at once", async () => {
  const { seed, clone } = world();
  const booted = git(clone, "rev-parse", "HEAD");
  commit(seed, "두 번째", { "packages/core/src/api.ts": "export const api = 2;\n" });
  git(seed, "push", "-q", "origin", "dev");
  const alone = panel(clone, { swap: () => false, running: { version: "0.4.3", commit: booted, startedAt: 0 } });
  await alone.panel.act(approval(await alone.panel.read()));
  await settled(alone.panel);
  const refused = await alone.panel.act({ kind: "restart", when: "now" });
  assert.equal(refused.result, "refused");
  assert.match(refused.detail ?? "", /supervisor 없이/);
  assert.ok(existsSync(alone.hold), "a restart the host could not make keeps the marker: the choice is still waiting");

  await alone.panel.act({ kind: "cancel" });
  const swaps: string[] = [];
  const supervised = panel(clone, {
    swap: (reason) => {
      swaps.push(reason);
      return true;
    },
    running: { version: "0.4.3", commit: booted, startedAt: 0 },
  });
  await supervised.panel.act(approval(await supervised.panel.read()));
  await settled(supervised.panel);
  const asked = await supervised.panel.act({ kind: "restart", when: "now" });
  assert.equal(asked.result, "restarting");
  assert.equal(swaps.length, 1);
  assert.equal(existsSync(supervised.hold), false);
  assert.equal((await supervised.panel.act({ kind: "cancel" })).result, "refused");
  assert.equal((await supervised.panel.read()).prepare?.restart?.when, "now");
});

test("the clone-wide lock keeps one writer out while another holds the checkout", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", { "packages/core/src/api.ts": "export const api = 2;\n" });
  git(seed, "push", "-q", "origin", "dev");
  const common = git(clone, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const one = panel(clone);
  assert.equal((await one.panel.read()).behind, 1, "the count stands, so the press has work to do");
  writeFileSync(join(common, "pivot-update.lock"), `${process.pid} ${Date.now()}\n`);
  await one.panel.act(approval(await one.panel.read()));
  const state = await settled(one.panel);
  assert.equal(state.prepare?.phase, "failed");
  assert.match(state.prepare?.error ?? "", /다른 Pivot/);
  assert.deepEqual(one.commands, [], "nothing ran against a checkout another Pivot holds");
  assert.equal(git(clone, "rev-parse", "HEAD"), git(seed, "rev-parse", "HEAD~1"));
});

test("a release installation's press hands the work to the release tool, and nothing else here writes", async () => {
  const { clone } = world();
  writeFileSync(join(clone, "pivot-release.json"), `${JSON.stringify({ format: 1, tag: "v0.4.3", oid: "a".repeat(40), commit: "b".repeat(40), sha256: "c".repeat(64) }, null, 2)}\n`);
  const asked: string[] = [];
  const created = createUpdatePanel({
    root: clone,
    newest: async () => ({ version: "0.4.5", tag: "v0.4.5", pin: "chosen" }),
    releaseUpdate: async (tag, pin) => {
      asked.push(tag, pin);
      return { result: "started", detail: "pivot-update.log" };
    },
  });
  const state = await created.read();
  assert.equal(state.kind, "release");
  assert.equal(state.versions.newest?.tag, "v0.4.5");
  assert.equal((await created.act({ kind: "apply" })).result, "refused");
  assert.equal((await created.act({ kind: "release-v1", pin: "stale" })).result, "refused");
  assert.deepEqual(await created.act({ kind: "release-v1", pin: "chosen" }), { result: "started", detail: "pivot-update.log" });
  assert.deepEqual(asked, ["v0.4.5", "chosen"], "the release tool stages, verifies and activates the published release");
});

test("a refused release launch allows another apply", async () => {
  const { clone } = world();
  writeFileSync(join(clone, "pivot-release.json"), JSON.stringify({ format: 1, tag: "v0.4.3", oid: "a".repeat(40), commit: "b".repeat(40), sha256: "c".repeat(64) }));
  let attempts = 0;
  const one = createUpdatePanel({ root: clone, channel: "dev", newest: async () => ({ tag: "v0.4.5", pin: "chosen" }),
    releaseUpdate: async () => ({ result: ++attempts === 1 ? "refused" : "started" }) });
  assert.equal((await one.read()).channel, "main");
  const press = { kind: "release-v1", pin: "chosen" } as const;
  assert.equal((await one.act(press)).result, "refused");
  assert.equal((await one.act(press)).result, "started");
  assert.equal(attempts, 2);
});

const running = { version: "0.4.3", commit: "a".repeat(40), startedAt: 0 };
const afterWork = { kind: "restart", when: "after-work" } as const;

async function openHost() {
  const messenger = createFakeMessenger();
  const executor = createFakeExecutor();
  const host = await startPivotHost({
    ...fauxModels(scripted(() => say("ok"))),
    openStorage: async () => new MemoryStorage(),
    extensions: [
      { name: "@pivot/test-messenger", facet: definePivotExtensionFacet(messenger, { entryId: messenger.name }) },
      { name: "@pivot/test-executor", facet: definePivotExtensionFacet(executor, { entryId: executor.name }) },
    ],
    executors: { test: { extension: executor.name } },
    defaultExecutor: "test",
    messengers: [messenger.name],
  });
  return { host, messenger };
}

test("after work restarts exactly once with an empty Core", async (t) => {
  const { host } = await openHost();
  t.after(() => host.close());
  const one = panel(world().clone, { running, busy: () => busy(host.current()?.core) });
  t.after(() => one.panel.close());
  const reply = await one.panel.act(afterWork);
  assert.deepEqual(reply, { result: "restarting" });
  assert.equal(one.swaps.length, 1);
});

test("after work waits beyond a page of working Tickets and ignores blocked and idle Tickets", async (t) => {
  const { host, messenger } = await openHost();
  t.after(() => host.close());
  const core = host.current()!.core;
  const ids: string[] = [];
  for (let i = 0; i < 26; i++) {
    const { source, triggerId } = await messenger.emit({ text: String(i), addressed: true });
    ids.push((await core.createTicket({ source, triggerId, brief: String(i) })).ticketId);
  }
  const wake = Promise.withResolvers<void>();
  let swaps = 0;
  const one = createUpdatePanel({
    root: world().clone,
    running,
    busy: () => busy(core),
    delay: () => wake.promise,
    swap: () => ++swaps === 1,
  });
  t.after(() => one.close());
  assert.equal((await core.read({ kind: "tickets", where: { status: ["working"] } })).total, 26);
  assert.deepEqual(await one.act(afterWork), { result: "queued", detail: "작업 중인 Ticket 있음" });
  assert.equal(swaps, 0);
  for (const ticketId of ids.slice(1)) await core.report({ ticketId, state: "idle", text: "done" });
  assert.equal(await busy(core), "작업 중인 Ticket 있음");
  await core.report({ ticketId: ids[0]!, state: "blocked", text: "waiting", question: "Which one?" });
  const page = await core.read({ kind: "tickets" });
  assert.equal(page.counts.blocked, 1);
  assert.equal(page.counts.idle, 25);
  wake.resolve();
  await waitUntil(() => swaps > 0, "restart after the last working Ticket blocks");
  assert.equal(swaps, 1);
});

test("a busy foreground host asks for a manual restart before promising a queue", async () => {
  const one = createUpdatePanel({ root: world().clone, running, busy: async () => "busy" });
  const answer = await one.act(afterWork);
  assert.equal(answer.result, "refused");
  assert.match(answer.detail ?? "", /직접|수동/);
  assert.equal((await one.read()).prepare?.restart, undefined);
});

test("cancel outlasts a refused restart restoring the pause marker", async () => {
  const writing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let held = false;
  const panel = createUpdatePanel({
    root: world().clone, running, swap: () => false,
    hold: {
      async set() { writing.resolve(); await finish.promise; held = true; },
      async clear() { held = false; },
    },
  });
  const restart = panel.act({ kind: "restart", when: "now" });
  await writing.promise;
  const cancel = panel.act({ kind: "cancel" });
  await setImmediate();
  finish.resolve();
  assert.equal((await restart).result, "canceled");
  assert.equal((await cancel).result, "canceled");
  assert.equal(held, false);
  await panel.close();
});

for (const scenario of ["requeue", "cancel during clear", "refused handoff"]) {
  test(`after work restart handles ${scenario}`, async () => {
    const wake = Promise.withResolvers<void>();
    const clearing = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let working = true;
    let swaps = 0;
    let held = false;
    const one = createUpdatePanel({
      root: world().clone,
      running,
      delay: () => wake.promise,
      busy: async () => working ? "busy" : undefined,
      swap: () => ++swaps > 1 || scenario !== "refused handoff",
      hold: {
        async set() { held = true; },
        async clear() {
          if (!working && scenario === "cancel during clear") {
            working = true;
            clearing.resolve();
            await resume.promise;
          }
          held = false;
        },
      },
    });
    assert.equal((await one.act(afterWork)).result, "queued");
    if (scenario === "requeue") {
      assert.equal((await one.act({ kind: "cancel" })).result, "canceled");
      assert.equal((await one.act(afterWork)).result, "queued");
    }
    working = false;
    wake.resolve();
    if (scenario === "cancel during clear") {
      await clearing.promise;
      const cancel = one.act({ kind: "cancel" });
      resume.resolve();
      assert.equal((await cancel).result, "canceled");
    }
    await setImmediate();
    assert.equal(swaps, scenario === "cancel during clear" ? 0 : 1);
    if (scenario === "refused handoff") {
      const state = await one.read();
      assert.equal(state.prepare?.restart, undefined);
      assert.match(state.prepare?.error ?? "", /재시작/);
      assert.ok(held);
      assert.equal((await one.act({ kind: "restart", when: "now" })).result, "restarting");
      assert.equal((await one.read()).prepare?.error, undefined);
      assert.equal(held, false);
    }
    await one.close();
  });
}

test("a host clearing a queued restart leaves no marker behind", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", { "packages/core/src/api.ts": "export const api = 2;\n" });
  git(seed, "push", "-q", "origin", "dev");
  const one = panel(clone, { busy: async () => "작업 중인 Ticket 1개" });
  await one.panel.act(approval(await one.panel.read()));
  await settled(one.panel);
  assert.equal((await one.panel.act({ kind: "restart", when: "after-work" })).result, "queued");
  await one.panel.close();
  assert.equal(existsSync(one.hold), false, "the next boot clears it anyway; a closing host does not leave it to be found");
});

test("canceling a queued after-work restart takes the restart back, even once the work ends", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", { "packages/core/src/api.ts": "export const api = 2;\n" });
  git(seed, "push", "-q", "origin", "dev");
  let working: string | undefined = "작업 중인 Ticket 1개";
  const one = panel(clone, { busy: async () => working });
  await one.panel.act(approval(await one.panel.read()));
  await settled(one.panel);
  assert.equal((await one.panel.act({ kind: "restart", when: "after-work" })).result, "queued");

  // The person presses 나중에 while the Ticket still runs: the waiter must not ask for a swap when it wakes up.
  assert.deepEqual(await one.panel.act({ kind: "cancel" }), { result: "canceled" });
  working = undefined;
  for (let attempt = 0; attempt < 100 && one.swaps.length === 0; attempt += 1) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(one.swaps, [], "a canceled restart asks for nothing, however idle the host becomes");
  assert.equal(existsSync(one.hold), false, "and the marker a cancel clears stays clear");
  await one.panel.close();
});

test("two failed isolated installs leave neither a hold nor an inactive checkout", async () => {
  const { seed, clone } = world();
  commit(seed, "두 번째", {
    "pnpm-lock.yaml": LOCK("      zod:\n        specifier: 4.0.0\n        version: 4.0.0\n"),
    "packages/core/src/api.ts": "export const api = 2;\n",
  });
  git(seed, "push", "-q", "origin", "dev");
  const one = panel(clone, { run: async () => ({ ok: false, output: "ERR_PNPM_OUTDATED_LOCKFILE" }) });
  await one.panel.act(approval(await one.panel.read()));
  assert.equal((await settled(one.panel)).prepare?.phase, "failed");
  assert.equal(existsSync(one.hold), false);
  assert.equal((await one.panel.act(approval(await one.panel.read()))).result, "started");
  const again = await settled(one.panel);
  assert.equal(again.prepare?.phase, "failed");
  assert.equal(existsSync(one.hold), false);
  assert.deepEqual(readdirSync(`${one.hold}.stage`), ["owner"]);
  assert.deepEqual(one.swaps, [], "and no activation happened in either attempt");
});

for (const queued of [false, true]) {
  test(`a failed work check ${queued ? "while queued" : "on request"} reports an error until retry`, async () => {
    const wake = Promise.withResolvers<void>();
    let working = queued;
    let readable = false;
    let swaps = 0;
    const one = createUpdatePanel({
      root: world().clone,
      running,
      delay: () => wake.promise,
      busy: async () => {
        if (working) return "busy";
        if (!readable) throw new Error("read failed");
        return undefined;
      },
      swap: () => ++swaps === 1,
    });
    const reply = await one.act(afterWork);
    const detail = "작업 상태 확인 불가: read failed";
    if (queued) {
      assert.equal(reply.result, "queued");
      working = false;
      wake.resolve();
      await setImmediate();
    } else assert.deepEqual(reply, { result: "refused", detail });
    const state = await one.read();
    assert.equal(state.prepare?.restart, undefined);
    assert.equal(state.prepare?.error, detail);
    assert.equal(swaps, 0);
    readable = true;
    assert.equal((await one.act(afterWork)).result, "restarting");
    assert.equal((await one.read()).prepare?.error, undefined);
    assert.equal(swaps, 1);
    await one.close();
  });
}

test("cancel while installing fences late completion and leaves the old checkout available", async () => {
  const { clone, seed } = world();
  commit(seed, "UI", { "packages/console/src/app.tsx": "new" });
  git(seed, "push", "-q", "origin", "dev");
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const one = panel(clone, { run: async () => {
    started.resolve();
    await resume.promise;
    return { ok: true, output: "" };
  } });
  const action = approval(await one.panel.read());
  await one.panel.act(action);
  await started.promise;
  await one.panel.act({ kind: "cancel" });
  resume.resolve();
  await waitUntil(() => !existsSync(one.commands[0]![2]!), "inactive candidate removed");
  assert.equal((await one.panel.read()).prepare?.phase, "idle");
  assert.equal(git(clone, "rev-parse", "HEAD"), action.base);
  assert.equal(existsSync(one.hold), false);
  assert.equal(one.builds(), 0);
});

test("a restart hands off the verified bytes once and rejects a changed page or owner", async () => {
  const { clone, seed } = world();
  commit(seed, "UI", { "packages/console/src/app.tsx": "new" });
  git(seed, "push", "-q", "origin", "dev");
  const one = panel(clone);
  const action = approval(await one.panel.read());
  await one.panel.act(action);
  assert.equal((await settled(one.panel)).prepare?.phase, "prepared");
  assert.equal((await one.panel.act(action)).result, "started");
  assert.equal((await one.panel.act({ ...action, target: action.base })).result, "refused");
  assert.equal((await one.panel.act({ kind: "restart", when: "now" })).result, "restarting");
  const [, id, hash] = one.swaps[0]!.split(" ");
  const root = `${one.hold}.stage`;
  const job = await loadCandidate(root, id!, hash!);
  const repo = await checkCandidate(root, job);
  const input = join(repo, "packages/console/src/app.tsx");
  const original = readFileSync(input);
  for (let index = 0; index < 8; index++) {
    writeFileSync(input, `change ${index}`);
    await verifiedPage(root, repo, job.target, async () => {
      const dir = mkdtempSync(join(repo, "packages/console/.dist-next-"));
      for (const name of PAGE_FILES) writeFileSync(join(dir, name), name);
      return { ok: true, dir, output: "" };
    });
  }
  writeFileSync(input, original);
  assert.ok(readdirSync(root).filter((name) => /^[a-f0-9]{64}$/.test(name)).length <= 5);
  assert.deepEqual(await verifiedPage(root, repo, job.target, async () => assert.fail("rebuilt")), job.page);
  assert.equal(one.builds(), 1);
  const page = join(root, job.page!.key, "page/app.js");
  const live = join(clone, "packages/console/dist/app.js");
  assert.equal(readFileSync(live, "utf8"), "console.log('page')\n");
  await assert.rejects(publishVerified(root, repo, job.target, job.page!, async () => { throw new Error("lost owner"); }), /lost owner/);
  assert.equal(existsSync(join(repo, "packages/console/dist/app.js")), false);
  await publishVerified(root, repo, job.target, job.page!, async () => {});
  const dist = join(repo, "packages/console/dist");
  const asset = join(dist, "app.js");
  const ino = statSync(asset).ino;
  assert.equal(await matchesPage(dist, job.page!.hashes), true);
  await assert.rejects(publishVerified(root, repo, job.target, job.page!, async () => { throw new Error("lost owner"); }), /lost owner/);
  await publishVerified(root, repo, job.target, job.page!, async () => {});
  assert.equal(statSync(asset).ino, ino, "an identical page was not replaced");
  writeFileSync(asset, "damaged");
  await publishVerified(root, repo, job.target, job.page!, async () => {});
  assert.equal(readFileSync(asset, "utf8"), "app.js");
  const active = readFileSync(join(dist, ACTIVE_PAGE), "utf8");
  writeFileSync(join(dist, `.page-${active}`, "app.js"), "damaged");
  assert.equal(await matchesPage(dist, job.page!.hashes), false);
  await assert.rejects(publishVerified(root, repo, job.target, job.page!, async () => {}), /archive changed/);
  writeFileSync(page, "corrupt");
  await assert.rejects(checkCandidate(root, job), /hash mismatch/);
  rmSync(page);
  symlinkSync(live, page);
  await assert.rejects(checkCandidate(root, job), /invalid page/);
  await assert.rejects(verifiedPage(root, repo, job.target), /invalid page/);
  assert.equal(existsSync(page), false);
  assert.equal(readFileSync(live, "utf8"), "console.log('page')\n");
  await assert.rejects(loadCandidate(root, "../", hash!));
  writeFileSync(join(root, "owner"), "2-other");
  await assert.rejects(loadCandidate(root, id!, hash!), /owner/);
});
