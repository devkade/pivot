import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./pivot", import.meta.url));

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pivot-cli-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "test home");
  const checkout = join(home, "pivot-prod");
  const state = join(home, ".pivot/bot");
  const config = join(state, "config.json");
  const plist = join(home, "Library/LaunchAgents/ai.pivot.bot.plist");
  const upstream = join(root, "upstream");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  const env = {
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_NOSYSTEM: "1",
    CALLS: calls,
    PLIST: plist,
    REPO: checkout,
  };
  mkdirSync(home);
  mkdirSync(upstream);
  mkdirSync(bin);
  copyFileSync(cli, join(bin, "pivot"));
  writeFileSync(calls, "");
  const run = (command: string, args: string[], cwd: string, extra = {}) => {
    const result = spawnSync(command, args, { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 20_000 });
    assert.ifError(result.error);
    return result;
  };
  const git = (cwd: string, ...args: string[]) => {
    const result = run("git", args, cwd);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(root, "config", "--global", `url.${upstream}.insteadOf`, "https://github.com/devkade/pivot.git");
  git(upstream, "init", "--quiet");
  git(upstream, "config", "user.name", "Fixture");
  git(upstream, "config", "user.email", "fixture@example.invalid");
  git(upstream, "config", "commit.gpgSign", "false");
  mkdirSync(join(upstream, "scripts"));
  writeFileSync(join(upstream, "scripts/deploy.sh"), `printf 'deploy %s in %s\\n' "$1" "$PWD" >> "$CALLS"
[ -z "\${DEPLOY_FAIL:-}" ] || exit 42
git fetch --quiet --tags && git checkout --quiet --detach "refs/tags/$1"
`);
  git(upstream, "add", ".");
  git(upstream, "commit", "--quiet", "-m", "First release");
  git(upstream, "tag", "v0.9.0");
  const publish = (tag: string) => {
    git(upstream, "commit", "--quiet", "--allow-empty", "-m", tag);
    git(upstream, "tag", "-am", tag, tag);
  };
  publish("v0.10.0");
  publish("v0.10.0-rc.1");
  publish("v99.0.0-rc.1");
  git(upstream, "tag", "adr-archive");

  const fake = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  fake("npm", `printf 'npm %s\\n' "$*" >> "$CALLS"
case "$*" in
  'run check-config -w @pivot/host') [ -z "\${BAD_CONFIG:-}" ] ;;
  'run launchd -w @pivot/host -- install --yes') mkdir -p "$(dirname "$PLIST")"; printf '%s\\n' "$REPO" > "$PLIST" ;;
esac`);
  fake("launchctl", `test "$1" = print
[ -f "$PLIST" ] && [ -z "\${NOT_LOADED:-}" ] || exit 1
printf 'working directory = %s\\nstate = running\\npid = 123\\n' "\${LOADED_REPO:-$REPO}"`);
  fake("plutil", 'test "$*" = "-extract WorkingDirectory raw -o - $PLIST"; cat "$PLIST"');

  const pivot = (args: string[], extra = {}) => run("pivot", args, upstream, extra);
  const commandLog = () => readFileSync(calls, "utf8");
  const install = () => {
    mkdirSync(state, { recursive: true });
    writeFileSync(config, '{"ownedBy":"person"}');
    const result = pivot(["install"]);
    assert.equal(result.status, 0, result.stderr);
  };
  return { checkout, commandLog, config, git, install, pivot, plist, publish, upstream };
}

test("pivot --help lists the release commands before any install", (t) => {
  const f = fixture(t);
  const help = f.pivot(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stdout.trim(), "usage: pivot install | update [vX.Y.Z] | status | --version");
  assert.equal(existsSync(f.checkout), false);
  assert.equal(f.commandLog(), "");
});

test("install pins a stable release, stops for config, and resumes without switching the tag", (t) => {
  const f = fixture(t);
  const first = f.pivot(["install"]);
  assert.equal(first.status, 1);
  assert.match(first.stderr, /log in to the model provider with pi.*config\.json.*rerun pivot install/);
  assert.equal(f.git(f.checkout, "rev-parse", "HEAD"), f.git(f.upstream, "rev-parse", "v0.10.0^{commit}"));
  assert.equal(f.commandLog(), "npm ci --ignore-scripts\n");
  assert.equal(existsSync(f.plist), false);

  f.publish("v0.11.0");
  writeFileSync(f.config, '{"ownedBy":"person"}');
  const invalid = f.pivot(["install"], { BAD_CONFIG: "1" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /fix the configuration or model login/);
  assert.equal(existsSync(f.plist), false);

  const resumed = f.pivot(["install"]);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /^checkout: v0\.10\.0 \([0-9a-f]+\)$/m);
  assert.match(f.commandLog(), /npm run check-config -w @pivot\/host\nnpm run launchd -w @pivot\/host -- install --yes\n$/);
  assert.equal(readFileSync(f.config, "utf8"), '{"ownedBy":"person"}');
  const installedAgain = f.pivot(["install"]);
  assert.equal(installedAgain.status, 1);
  assert.match(installedAgain.stderr, /LaunchAgent already exists/);
});

test("update selects the remote release, supports a named pin, and returns deploy failures", (t) => {
  const f = fixture(t);
  f.install();
  f.publish("v0.11.0");
  f.git(f.checkout, "tag", "v99.0.0");
  const latest = f.pivot(["update"]);
  assert.equal(latest.status, 0, latest.stderr);
  assert.ok(f.commandLog().includes(`deploy v0.11.0 in ${f.checkout}\n`));
  const before = f.commandLog();
  const current = f.pivot(["update"]);
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /already on v0\.11\.0/);
  assert.equal(f.commandLog(), before);

  const failed = f.pivot(["update", "v0.9.0"], { DEPLOY_FAIL: "1" });
  assert.equal(failed.status, 42);
  assert.ok(f.commandLog().endsWith(`deploy v0.9.0 in ${f.checkout}\n`));
  const named = f.pivot(["update", "v0.9.0"]);
  assert.equal(named.status, 0, named.stderr);
  assert.equal(f.git(f.checkout, "rev-parse", "HEAD"), f.git(f.upstream, "rev-parse", "v0.9.0"));
});

test("status distinguishes a loaded service on this checkout from stopped or mismatched services", (t) => {
  const f = fixture(t);
  f.install();
  const status = f.pivot(["status"]);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /checkout: v0\.10\.0 \([0-9a-f]+\)[\s\S]*state = running\npid = 123/);
  const stopped = f.pivot(["status"], { NOT_LOADED: "1" });
  assert.equal(stopped.status, 1);
  assert.match(stopped.stdout, /LaunchAgent: not loaded/);
  const other = f.pivot(["status"], { LOADED_REPO: f.upstream });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /does not point at/);
  const version = f.pivot(["--version"], { NOT_LOADED: "1" });
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^checkout: v0\.10\.0/);
});

test("update refuses unsafe inputs before invoking deploy", (t) => {
  const f = fixture(t);
  f.install();
  const before = f.commandLog();
  const refuse = (args: string[], message: RegExp, extra = {}, code = 1) => {
    const result = f.pivot(args, extra);
    assert.equal(result.status, code, result.stderr);
    assert.match(result.stderr, message);
    assert.equal(f.commandLog(), before);
  };
  refuse(["update", "main"], /usage:/, {}, 2);
  refuse(["update"], /unset PIVOT_HOME/, { PIVOT_HOME: "/dev-instance" });
  refuse(["update"], /unset PIVOT_CONFIG/, { PIVOT_CONFIG: "/dev-config.json" });
  refuse(["update"], /not loaded/, { NOT_LOADED: "1" });
  refuse(["update"], /loaded .*does not point at/, { LOADED_REPO: f.upstream });
  writeFileSync(f.plist, `${f.upstream}\n`);
  refuse(["update"], /plist does not point at/);
  writeFileSync(f.plist, `${f.checkout}\n`);
  f.git(f.checkout, "tag", "v0.12.0");
  refuse(["update", "v0.12.0"], /no remote release tag/);
  f.git(f.checkout, "tag", "-f", "v0.9.0", "HEAD");
  refuse(["update", "v0.9.0"], /refusing to deploy a moved tag/);
  writeFileSync(join(f.checkout, "local-file"), "leave this intact");
  refuse(["update"], /local changes/);
});
