import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const launcher = source("./pivot.mjs");
const builder = source("./build-release.mjs");
const archive = "pivot-runtime.tar.gz";
const metadata = "pivot-release.json";

interface Sandbox {
  env: NodeJS.ProcessEnv;
  home: string;
  install: string;
  current: string;
  config: string;
  plist: string;
  label: string;
  loaded: string;
  repo: string;
  published: string;
  run(command: string, args: string[], extra?: Record<string, string>): SpawnSyncReturns<string>;
  git(...args: string[]): string;
  pivot(args: string[], extra?: Record<string, string>): SpawnSyncReturns<string>;
  serviceCalls(): string;
  shim(name: string, body: string): void;
  rows(path?: string): unknown[];
  publish(tag: string, behavior?: string, annotated?: boolean): { commit: string; oid: string };
  configure(): void;
}

function sandbox(t: TestContext): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pivot-artifacts-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "test home");
  const install = join(home, "runtime install");
  const current = join(install, "current");
  const state = join(home, ".pivot/bot/state");
  const config = join(home, ".pivot/bot/config.json");
  const db = join(state, "pivot.sqlite");
  const telemetryDb = join(state, "telemetry.sqlite");
  const label = "example.pivot.test";
  const plist = join(home, "Library/LaunchAgents", `${label}.plist`);
  const loaded = join(root, "loaded");
  const calls = join(root, "service-calls");
  const repo = join(root, "upstream");
  const published = join(root, "published");
  const bin = join(root, "bin");
  for (const dir of [repo, published, bin, state]) mkdirSync(dir, { recursive: true });
  copyFileSync(launcher, join(bin, "pivot"));
  writeFileSync(calls, "");
  const env = {
    HOME: home, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: "1", TMPDIR: root,
    PIVOT_INSTALL_DIR: install, PIVOT_LAUNCH_AGENT_LABEL: label, PIVOT_DEPLOY_OPEN_TIMEOUT: "1",
    PUBLISHED: published, REMOTE: repo, CALLS: calls, LOADED: loaded, PLIST: plist, CONFIG: config, DB: db, TELEMETRY_DB: telemetryDb,
    GIT_AUTHOR_NAME: "Fixture", GIT_COMMITTER_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  function run(command: string, args: string[], extra = {}) {
    const result = spawnSync(command, args, { cwd: repo, env: { ...env, ...extra }, encoding: "utf8", timeout: 20_000 });
    assert.ifError(result.error);
    return result;
  }
  function git(...args: string[]) {
    const result = run("git", args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const pivot = (args: string[], extra = {}) => run("pivot", args, extra);
  const serviceCalls = () => readFileSync(calls, "utf8");
  function shim(name: string, body: string) {
    writeFileSync(join(bin, name), `#!/bin/sh\nset -eu\n${body}\n`, { mode: 0o755 });
  }
  function rows(path = db) {
    const database = new DatabaseSync(path, { readOnly: true });
    try { return database.prepare("select value from events order by rowid").all().map((row) => row.value); }
    finally { database.close(); }
  }
  function publish(tag: string, behavior = "open", annotated = true) {
    writeFileSync(join(repo, "packages/host/src/behavior"), behavior);
    git("add", ".");
    git("commit", "--quiet", "--allow-empty", "-m", tag);
    git("tag", ...(annotated ? ["-am", tag] : []), tag);
    const result = run(process.execPath, [builder, tag, join(published, tag)]);
    assert.equal(result.status, 0, result.stderr);
    return { commit: git("rev-parse", `${tag}^{commit}`), oid: git("rev-parse", tag) };
  }
  function configure() {
    writeFileSync(config, '{"plugins":{}}\n');
    for (const path of [db, telemetryDb]) {
      const database = new DatabaseSync(path);
      database.exec("pragma journal_mode=wal; create table events(value); insert into events values('before');");
      database.close();
    }
  }
  return { env, home, install, current, config, plist, label, loaded, repo, published, run, git, pivot, serviceCalls, shim, rows, publish, configure };
}

function seedRuntime(f: Sandbox) {
  f.git("config", "--global", `url.${f.repo}.insteadOf`, "https://github.com/devkade/pivot.git");
  f.git("init", "--quiet");
  const host = join(f.repo, "packages/host");
  const entries = join(host, "src");
  const launchd = join(host, "launchd");
  for (const dir of [entries, join(entries, "cli"), launchd, join(host, "test"), join(f.repo, "extensions/sample"), join(f.repo, "scripts")]) mkdirSync(dir, { recursive: true });
  copyFileSync(source("./deploy.sh"), join(f.repo, "scripts/deploy.sh"));
  mkdirSync(join(entries, "update"));
  for (const file of ["recovery.ts", "recovery.lazy.ts"]) copyFileSync(source(`../packages/host/src/update/${file}`), join(entries, "update", file));
  writeFileSync(join(entries, "storage.ts"), `export * from ${JSON.stringify(new URL("../packages/host/src/storage.ts", import.meta.url).href)};`);
  writeFileSync(join(entries, "status.ts"), `import { databaseCounts } from './storage.ts'; export function readStatusOf(path) { return databaseCounts(path); }`);
  for (const path of ["src/cli/launchd-cli.ts", "src/launchd.ts", "src/paths.ts", "launchd/ai.pivot.bot.plist.in"]) {
    copyFileSync(source(`../packages/host/${path}`), join(host, path));
  }
  writeFileSync(join(f.repo, "package.json"), '{"name":"fixture","private":true,"type":"module"}');
  writeFileSync(join(f.repo, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n  - extensions/*\n");
  writeFileSync(join(host, "package.json"), '{"name":"@pivot/host","version":"1.0.0","type":"module"}');
  // It depends on the host the way the real tree's manifests do, with a `workspace:` pin, so the release's own install
  // makes the workspace link: that is what proves the install ran here rather than reaching into a checkout.
  writeFileSync(join(f.repo, "extensions/sample/package.json"), '{"name":"@pivot/sample","version":"1.0.0","type":"module","dependencies":{"@pivot/host":"workspace:*"}}');
  writeFileSync(join(host, "test/local.test.ts"), "not for distribution\n");
  writeFileSync(join(f.repo, "internal.txt"), "not for distribution\n");
  const dependencies = f.run("pnpm", ["install", "--lockfile-only", "--ignore-scripts", "--offline"]);
  assert.equal(dependencies.status, 0, dependencies.stderr);
  writeFileSync(join(entries, "cli", "migrate-cli.ts"), `import { readFileSync, writeFileSync } from 'node:fs';
if (process.argv[2] !== '--settings-only') process.exit(2);
const config = process.env.CONFIG!;
writeFileSync(config, readFileSync(config, 'utf8').replace('plugins', 'extensions'));
`);
  writeFileSync(join(entries, "cli", "check-config-cli.ts"), `import { readFileSync } from 'node:fs';
if (process.env.BAD_CONFIG || readFileSync(new URL('../behavior', import.meta.url), 'utf8') === 'bad-config' ||
    !('extensions' in JSON.parse(readFileSync(process.env.CONFIG!, 'utf8')))) process.exit(78);
`);
  // `supervisor-cli.ts` stays beside `src/`: the launchd plist names that path, and this fixture mirrors the tree.
  for (const name of ["status", "prompts", "setup"]) {
    writeFileSync(join(entries, "cli", `${name}-cli.ts`), `console.log('${name}', JSON.stringify(process.argv.slice(2)), process.cwd(), process.env.PIVOT_HOME ?? 'default');
process.exitCode = Number(process.env.FIXTURE_EXIT ?? 0);
`);
  }
  writeFileSync(join(entries, "supervisor-cli.ts"), `console.log('supervisor', JSON.stringify(process.argv.slice(2)), process.cwd(), process.env.PIVOT_HOME ?? 'default');
process.exitCode = Number(process.env.FIXTURE_EXIT ?? 0);
`);
}

function simulateServices(f: Sandbox) {
  f.shim("gh", `
if [ "$1" = api ]; then
  for dir in "$PUBLISHED"/*; do [ -d "$dir" ] && basename "$dir"; done
else
  test "$1 $2" = 'release download'
  tag="$3"; if [ "$8" = --output ]; then cat "$PUBLISHED/$tag/${metadata}"; exit; fi; shift 3
  while [ "$1" != --dir ]; do shift; done
  cp "$PUBLISHED/$tag/${archive}" "$PUBLISHED/$tag/${metadata}" "$2/"
fi`);
  f.shim("launchctl", `
case "$1" in
  print)
    if [ ! -f "$LOADED" ]; then echo 'Could not find service' >&2; exit 113; fi
    printf 'working directory = %s\\nstate = running\\npid = 99999999\\n' "$(cat "$LOADED")"; exit;;
  bootstrap|kickstart|bootout) printf '%s\\n' "$1" >> "$CALLS";;
  *) exit 3;;
esac
case "$1" in
  bootout) rm "$LOADED"; exit;;
  bootstrap)
    plutil -extract WorkingDirectory raw -o - "$3" > "$LOADED"
    test "$(plutil -extract ProgramArguments.1 raw -o - "$3")" = "$(cat "$LOADED")/packages/host/src/supervisor-cli.ts";;
esac
working="$(cat "$LOADED")"
log="$HOME/.pivot/bot/state/logs/pivot.out.log"
mkdir -p "$(dirname "$log")"
# The old service has no artifact marker. It remains startable after a failed cutover.
if [ ! -f "$working/packages/host/src/behavior" ]; then exit; fi
if [ "$(cat "$working/packages/host/src/behavior")" = wrong-tag ]; then
  echo "v0.0.1 stale" > "$PIVOT_INSTALL_DIR/.install-lock/ready"
  echo 'pivot: open (attempt 1)' >> "$log"
  exit
fi
if [ "$(cat "$working/packages/host/src/behavior")" = never-open ] || [ "$(readlink "$working")" = "releases/\${FAIL_BOOT_TAG:-}" ]; then
  node --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; for (const path of [process.env.DB, process.env.TELEMETRY_DB]) new DatabaseSync(path).prepare("insert into events values(?)").run("failed-release-write");'
  echo starting >> "$log"
else
  node --input-type=module -e 'import { join } from "node:path"; import { pathToFileURL } from "node:url";
    const root = process.argv[1]; const {beginOpen} = await import(pathToFileURL(join(root, "packages/host/src/update/recovery.ts")));
    const resume = beginOpen(join(process.env.HOME, ".pivot/bot/state"), root, true);
    if (resume) {
      const {readFileSync,writeFileSync} = await import("node:fs");
      const {tag,commit} = JSON.parse(readFileSync(join(root, "pivot-release.json")));
      writeFileSync(join(process.env.PIVOT_INSTALL_DIR, ".install-lock/ready"), tag + " " + commit);
      resume();
      if (process.env.BLOCK_RETENTION) (await import("node:fs")).mkdirSync(join(process.env.PIVOT_INSTALL_DIR, "previous"));
    }' "$working"
  echo 'pivot: open (attempt 1)' >> "$log"
fi`);
  // Use the system plist parser on macOS; the fixture emits a deterministic XML template.
  if (process.platform !== "darwin") {
    f.shim("plutil", `node --input-type=module -e '
import { readFileSync } from "node:fs";
const [key, file] = process.argv.slice(1);
const xml = readFileSync(file, "utf8");
const match = key === "WorkingDirectory" ? /<key>WorkingDirectory<\\/key>\\s*<string>([^<]*)/ : /<key>ProgramArguments<\\/key>\\s*<array>\\s*<string>[^<]*<\\/string>\\s*<string>([^<]*)/;
const value = match.exec(xml)?.[1];
if (!value) process.exit(1);
console.log(value);' "$2" "$6"`);
  }
}

function fixture(t: TestContext) {
  const f = sandbox(t);
  seedRuntime(f);
  simulateServices(f);
  const first = f.publish("v0.9.0", "open", false);
  const stable = f.publish("v0.10.0");
  // These exist as tags but do not have published runtime assets.
  f.git("tag", "v1.0.0");
  f.git("tag", "v9.0.0-rc.1");
  return { ...f, first, stable };
}

function installFirst(f: Sandbox) {
  f.configure();
  const installed = f.pivot(["install"]);
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
}

test("pivot help and invalid argument exits do not create an installation", (t) => {
  const f = sandbox(t);
  const help = f.pivot(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  const commands = Array.from(help.stdout.matchAll(/^ {2}(\S+)/gm), (line) => line[1]);
  assert.deepEqual(commands, ["install", "update", "check", "rollback", "uninstall", "status", "version", "--version", "start", "setup", "check-config", "launchd", "migrate", "prompts", "-h,"]);
  for (const name of commands.slice(0, -1)) assert.equal(f.pivot([name!, "--help"]).status, 0);
  assert.equal(f.pivot(["unknown"]).status, 2);
  assert.equal(f.pivot(["update", "main"]).status, 2);
  assert.equal(f.pivot(["update", "--dry-run", "--dry-run"]).status, 2);
  assert.equal(f.pivot(["install"], { PIVOT_HOME: "/other-instance" }).status, 1);
  assert.equal(f.pivot(["update"], { PIVOT_CONFIG: "/other-config.json" }).status, 1);
  assert.equal(existsSync(f.install), false);
});

test("version aliases need neither config nor an installed runtime to report minimums", (t) => {
  const f = sandbox(t);
  const result = f.pivot(["version"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^installed: none\nruntime minimums: Node\.js >=24; pi >=1\.5\.0; pnpm 11\n$/);
  assert.equal(f.pivot(["--version"]).stdout, result.stdout);
  assert.equal(existsSync(f.install), false);
});

test("a Pivot agent shell cannot change a release installation", (t) => {
  const f = fixture(t);
  installFirst(f);
  const before = f.serviceCalls();
  const session = { PIVOT_AGENT_SESSION: "1" };
  for (const args of [["install", "--prepare"], ["update"], ["rollback"], ["uninstall", "--yes", "--stop"]]) {
    const refused = f.pivot(args, session);
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /the owner must run pivot .* from a terminal/);
  }
  assert.equal(f.pivot(["update", "--dry-run"], session).status, 0);
  assert.equal(f.pivot(["check"], session).status, 0);
  assert.equal(f.serviceCalls(), before);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
});

// A release carries the console page built from its tag: a fixture console package whose build writes the three files.
function releaseWithConsole(t: TestContext, build: string) {
  const f = sandbox(t);
  seedRuntime(f);
  const dir = join(f.repo, "packages/console");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@pivot/console", version: "1.0.0", type: "module", scripts: { build } }));
  const locked = f.run("pnpm", ["install", "--lockfile-only", "--ignore-scripts", "--offline"]);
  assert.equal(locked.status, 0, locked.stderr);
  writeFileSync(join(f.repo, "packages/host/src/behavior"), "open");
  f.git("add", ".");
  f.git("commit", "--quiet", "-m", "v1.0.0");
  f.git("tag", "-am", "v1.0.0", "v1.0.0");
  return f;
}

test("a release archive carries the four page files built from its tag, beside the tree's own entries", (t) => {
  const f = releaseWithConsole(t, `node -e "const fs = process.getBuiltinModule('fs'); fs.mkdirSync('dist', { recursive: true }); for (const name of ['index.html', 'app.js', 'app.css', 'diagram.js']) fs.writeFileSync('dist/' + name, name)"`);
  const built = f.run(process.execPath, [builder, "v1.0.0", join(f.published, "v1.0.0")]);
  assert.equal(built.status, 0, built.stderr);
  const listed = f.run("tar", ["-tzf", join(f.published, "v1.0.0", archive)]).stdout.split("\n");
  for (const name of ["index.html", "app.js", "app.css", "diagram.js"]) assert.ok(listed.includes(`packages/console/dist/${name}`), name);
  assert.ok(listed.includes("packages/console/package.json"));
  assert.equal(readdirSync(dirname(f.home)).filter((name) => name.startsWith("pivot-release-page-")).length, 0, "the scratch copy is gone");
});

test("a release archive carries an older tag whose renderer is bundled in app.js", (t) => {
  const f = releaseWithConsole(t, `node -e "const fs = process.getBuiltinModule('fs'); fs.mkdirSync('dist', { recursive: true }); for (const name of ['index.html', 'app.js', 'app.css']) fs.writeFileSync('dist/' + name, name)"`);
  const built = f.run(process.execPath, [builder, "v1.0.0", join(f.published, "v1.0.0")]);
  assert.equal(built.status, 0, built.stderr);
  const listed = f.run("tar", ["-tzf", join(f.published, "v1.0.0", archive)]).stdout.split("\n");
  for (const name of ["index.html", "app.js", "app.css"]) assert.ok(listed.includes(`packages/console/dist/${name}`), name);
  assert.ok(!listed.includes("packages/console/dist/diagram.js"));
});

// The page's build tools are devDependencies; a production or omit-dev environment (a shell with NODE_ENV=production,
// or npm's own omit setting) must not drop them from the release build's install, which pnpm does not read them for.
test("a release build installs the console's dev dependencies even when the environment omits them", (t) => {
  // The dev dependency is linked beside the package that declares it, which is where pnpm puts it.
  const f = releaseWithConsole(t, `node -e "const fs = process.getBuiltinModule('fs'); if (!fs.existsSync('node_modules/fixture-tool/package.json')) process.exit(1); fs.mkdirSync('dist', { recursive: true }); for (const name of ['index.html', 'app.js', 'app.css', 'diagram.js']) fs.writeFileSync('dist/' + name, name)"`);
  const tool = join(f.repo, "vendor/fixture-tool");
  mkdirSync(tool, { recursive: true });
  writeFileSync(join(tool, "package.json"), '{"name":"fixture-tool","version":"1.0.0"}');
  const manifest = join(f.repo, "packages/console/package.json");
  const parsed = JSON.parse(readFileSync(manifest, "utf8"));
  writeFileSync(manifest, JSON.stringify({ ...parsed, devDependencies: { "fixture-tool": "file:../../vendor/fixture-tool" } }));
  const locked = f.run("pnpm", ["install", "--lockfile-only", "--ignore-scripts", "--offline"]);
  assert.equal(locked.status, 0, locked.stderr);
  f.git("add", ".");
  f.git("commit", "--quiet", "-m", "dev dependency");
  f.git("tag", "-am", "v1.0.1", "v1.0.1");
  for (const omit of [{ NODE_ENV: "production" }, { npm_config_omit: "dev" }, { npm_config_production: "true" }] as Record<string, string>[]) {
    const out = join(f.published, `v1.0.1-${Object.keys(omit)[0]}`);
    const built = f.run(process.execPath, [builder, "v1.0.1", out], omit);
    assert.equal(built.status, 0, `${JSON.stringify(omit)}: ${built.stderr}`);
    assert.ok(f.run("tar", ["-tzf", join(out, archive)]).stdout.split("\n").includes("packages/console/dist/app.js"));
  }
});

test("a release build whose page build fails leaves no scratch copy and no release metadata", (t) => {
  const f = releaseWithConsole(t, `node -e "process.exit(1)"`);
  const built = f.run(process.execPath, [builder, "v1.0.0", join(f.published, "v1.0.0")]);
  assert.notEqual(built.status, 0);
  assert.equal(readdirSync(dirname(f.home)).filter((name) => name.startsWith("pivot-release-page-")).length, 0, "the scratch copy is gone");
  assert.equal(existsSync(join(f.published, "v1.0.0", metadata)), false);
});

test("install pins a published artifact and resumes at its tag after model or config setup", (t) => {
  const f = fixture(t);
  const first = f.pivot(["install"]);
  assert.equal(first.status, 1);
  assert.match(first.stderr, /put config\.json.*rerun pivot install/);
  assert.equal(readlinkSync(join(f.install, "pending")), "releases/v0.10.0");
  assert.equal(existsSync(f.current), false);
  assert.equal(existsSync(f.plist), false);
  const staged = join(f.install, "releases/v0.10.0");
  assert.equal(existsSync(join(staged, ".git")), false);
  assert.equal(existsSync(join(staged, "internal.txt")), false);
  assert.equal(existsSync(join(staged, "packages/host/test/local.test.ts")), false);
  assert.ok(existsSync(join(staged, "node_modules/.modules.yaml")), "the staged release installed its own dependencies, from the lock it carries");
  assert.equal(realpathSync(join(staged, "extensions/sample/node_modules/@pivot/host")), realpathSync(join(staged, "packages/host")), "a workspace link resolves inside the release, not to a checkout");
  f.publish("v0.11.0");
  f.configure();
  const invalid = f.pivot(["install"], { BAD_CONFIG: "1" });
  assert.equal(invalid.status, 78, invalid.stderr);
  assert.equal(f.serviceCalls(), "");
  assert.equal(readFileSync(f.config, "utf8"), '{"plugins":{}}\n');
  const resumed = f.pivot(["install"]);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /^active: v0\.10\.0 /m);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(existsSync(join(f.install, "pending")), false);
  assert.equal(readFileSync(f.config, "utf8"), '{"extensions":{}}\n');
  assert.match(readFileSync(f.plist, "utf8"), /<string>example\.pivot\.test<\/string>/);
  assert.equal(readFileSync(f.loaded, "utf8").trim(), f.current);
  assert.deepEqual(f.rows(), ["before"]);
  assert.match(f.pivot(["install"]).stderr, /already exists/);
});

test("a Console pin survives a newer publication and both readers see the lock owner's result", async (t) => {
  const f = fixture(t);
  installFirst(f);
  const tag = "v0.11.0";
  f.publish(tag);
  const { pin } = JSON.parse(f.pivot(["check", "--json"]).stdout);
  f.publish("v0.12.0");
  const update = ["update", tag, "--pin", pin];
  const before = f.serviceCalls();
  const path = join(f.published, tag, metadata);
  const original = readFileSync(path);
  writeFileSync(path, Buffer.concat([original, Buffer.from(" ")]));
  assert.match(f.pivot(update).stderr, /selected release/);
  assert.equal(f.serviceCalls(), before);
  const read = () => JSON.parse(f.pivot(["update", "--result"]).stdout);
  const failure = read();
  assert.equal(failure.stage, "failed");
  const lock = join(f.install, ".install-lock");
  mkdirSync(lock);
  assert.match(f.pivot(update).stderr, /transaction holds/);
  assert.deepEqual(read(), failure);
  rmSync(lock, { recursive: true });
  writeFileSync(path, original);
  const { releaseResult, launchReleaseUpdate } = await import("@pivot/host");
  const state = join(f.home, ".pivot/bot/state");
  const log = join(state, "pivot-update.log");
  const reply = await launchReleaseUpdate({ launcher: join(dirname(f.home), "bin/pivot"), log }, tag, pin, f.env);
  assert.equal(reply.result, "started", readFileSync(log, "utf8"));
  const { setTimeout: delay } = await import("node:timers/promises");
  const deadline = Date.now() + 20_000;
  let result = await releaseResult(state);
  while (result?.stage === "running" && Date.now() < deadline) {
    await delay(50);
    result = await releaseResult(state);
  }
  assert.equal(result?.stage, "complete", readFileSync(log, "utf8"));
  assert.equal(readlinkSync(f.current), `releases/${tag}`, readFileSync(log, "utf8"));
  assert.deepEqual(result, read());
  assert.equal(result?.tag, tag);
});

test("a retention failure leaves the admitted release running", (t) => {
  const f = fixture(t);
  installFirst(f);
  f.publish("v0.11.0");
  const result = f.pivot(["update"], { BLOCK_RETENTION: "1" });
  assert.notEqual(result.status, 0);
  assert.equal(readlinkSync(f.current), "releases/v0.11.0");
  assert.match(f.serviceCalls().trim(), /bootstrap$/);
  assert.match(result.stderr, /retention/);
});

test("preview is read-only and update keeps the previous release; an explicit lightweight tag also works", (t) => {
  const f = fixture(t);
  installFirst(f);
  const next = f.publish("v0.11.0");
  const before = f.serviceCalls();
  const plist = readFileSync(f.plist, "utf8");
  const config = readFileSync(f.config, "utf8");
  const preview = f.pivot(["update", "--dry-run"]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(preview.stdout.trim().split("\n"), [
    `installed: v0.10.0 (${f.stable.commit})`,
    "Activation will restart the LaunchAgent and supervisor. One-way migrations need separate approval and zero open Tickets. A restore may lose records since backup.",
    `target: v0.11.0 (${next.commit}; tag object ${next.oid})`,
  ]);
  assert.equal(f.serviceCalls(), before);
  assert.equal(readFileSync(f.plist, "utf8"), plist);
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.equal(existsSync(join(f.install, "releases/v0.11.0")), false);
  assert.equal(f.pivot(["update"]).status, 0);
  assert.equal(readlinkSync(f.current), "releases/v0.11.0");
  assert.ok(existsSync(join(f.install, "releases/v0.10.0/node_modules")));
  assert.match(f.pivot(["update"]).stdout, /already on v0\.11\.0/);
  assert.equal(f.pivot(["update", "v0.9.0"]).status, 0);
  rmSync(f.config);
  const version = f.pivot(["--version"]);
  assert.equal(version.status, 0, version.stderr);
  assert.deepEqual(version.stdout.trim().split("\n"), [`installed: v0.9.0 (${f.first.commit})`, "runtime minimums: Node.js >=24; pi >=1.5.0; pnpm 11"]);
  assert.equal(f.pivot(["version"]).stdout, version.stdout);
});

test("check reports newer, current, and unavailable releases without staging or touching the service", (t) => {
  const f = fixture(t);
  assert.equal(f.pivot(["check"]).status, 1);
  installFirst(f);
  const calls = f.serviceCalls();
  const config = readFileSync(f.config, "utf8");
  assert.match(f.pivot(["check"]).stdout, /up to date/);
  f.publish("v0.11.0");
  const latest = f.pivot(["check"]);
  assert.equal(latest.status, 3, latest.stderr);
  assert.match(latest.stdout, /installed v0\.10\.0; release v0\.11\.0: update available/);
  assert.equal(f.pivot(["check", "--tag", "v0.9.0"]).status, 0);
  assert.equal(f.pivot(["check", "--tag", "v1.0.0"]).status, 1);
  assert.equal(f.pivot(["check", "--tag"]).status, 2);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(existsSync(join(f.install, "releases/v0.11.0")), false);
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.equal(f.serviceCalls(), calls);
});

test("update --from verifies local assets against the published tag without downloading the release", (t) => {
  const f = fixture(t);
  installFirst(f);
  const tag = "v0.11.0";
  f.publish(tag);
  const folder = join(f.published, tag);
  const asset = join(folder, archive);
  const bytes = readFileSync(asset);
  const remoteRecord = join(f.published, "published-manifest.json");
  copyFileSync(join(folder, metadata), remoteRecord);
  f.shim("gh", `
if [ "$1" = api ]; then echo ${tag}; exit; fi
test "$1 $2 $3" = 'release download ${tag}'
test "$6 $7 $8 $9" = '--pattern ${metadata} --output -'
cat "$PUBLISHED/published-manifest.json"`);
  const before = f.serviceCalls();
  const preview = f.pivot(["update", "--from", folder, "--dry-run"]);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /target: v0\.11\.0/);
  assert.equal(existsSync(join(f.install, "releases", tag)), false);
  writeFileSync(asset, "corrupt");
  assert.match(f.pivot(["update", "--from", folder]).stderr, /checksum mismatch/);
  const record = JSON.parse(readFileSync(remoteRecord, "utf8"));
  writeFileSync(join(folder, metadata), JSON.stringify({ ...record, sha256: createHash("sha256").update("corrupt").digest("hex") }));
  assert.match(f.pivot(["update", "--from", folder]).stderr, /checksum mismatch/);
  copyFileSync(remoteRecord, join(folder, metadata));
  assert.equal(f.pivot(["update", tag, "--from", folder]).status, 2);
  assert.match(f.pivot(["update", "--no-restart"]).stderr, /activation must stop the service/);
  assert.equal(f.serviceCalls(), before);
  writeFileSync(asset, bytes);
  const updated = f.pivot(["update", "--from", folder]);
  assert.equal(updated.status, 0, updated.stderr);
  assert.equal(readlinkSync(f.current), `releases/${tag}`);
  assert.deepEqual(readFileSync(asset), bytes);
});

test("rollback selects only the retained release and leaves both links and data intact on failure", (t) => {
  const f = fixture(t);
  installFirst(f);
  assert.match(f.pivot(["rollback"]).stderr, /no previous release/);
  f.publish("v0.11.0");
  assert.equal(f.pivot(["update"]).status, 0);
  const previous = join(f.install, "previous");
  assert.equal(readlinkSync(previous), "releases/v0.10.0");
  const calls = f.serviceCalls();
  const refused = f.pivot(["rollback", "--expect", "v0.9.0"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /expected previous release v0\.9\.0, found v0\.10\.0/);
  assert.equal(f.serviceCalls(), calls);
  const config = readFileSync(f.config, "utf8");
  const failed = f.pivot(["rollback"], { FAIL_BOOT_TAG: "v0.10.0" });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /rollback completed/);
  assert.equal(readlinkSync(f.current), "releases/v0.11.0");
  assert.equal(readlinkSync(previous), "releases/v0.10.0");
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.deepEqual(f.rows(), ["before"]);
  f.shim("gh", "exit 99");
  const rolledBack = f.pivot(["rollback", "--expect", "v0.10.0"]);
  assert.equal(rolledBack.status, 0, rolledBack.stderr);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(readlinkSync(previous), "releases/v0.11.0");
});

test("status --install verifies current and previous archives, embedded commit and installed files without loading host config", (t) => {
  const f = fixture(t);
  installFirst(f);
  f.publish("v0.11.0");
  assert.equal(f.pivot(["update"]).status, 0);
  rmSync(f.config);
  const current = join(f.install, "current");
  const previous = join(f.install, "previous");
  const result = f.pivot(["status", "--install"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /release installation[\s\S]*current: v0\.11\.0[\s\S]*previous: v0\.10\.0/);

  function problem(pattern: RegExp) {
    const result = f.pivot(["status", "--install"]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, pattern);
    assert.match(result.stderr, /repair:/);
  }

  const file = join(current, "packages/host/src/behavior");
  writeFileSync(file, "changed");
  problem(/installed file differs.*behavior/);
  writeFileSync(file, "open");
  const previousArchive = join(previous, archive);
  const bytes = readFileSync(previousArchive);
  writeFileSync(previousArchive, "changed");
  problem(/checksum mismatch/);
  writeFileSync(previousArchive, bytes);
  const previousManifest = join(previous, metadata);
  const record = JSON.parse(readFileSync(previousManifest, "utf8"));
  writeFileSync(previousManifest, JSON.stringify({ ...record, commit: f.first.commit }));
  problem(/archive commit does not match/);
  writeFileSync(previousManifest, JSON.stringify(record));
  rmSync(previous);
  symlinkSync("releases/v0.11.0", previous);
  problem(/previous points to the current release/);
  rmSync(current);
  symlinkSync("releases/v9.0.0", current);
  problem(/invalid release directory/);

  const checkout = f.pivot(["status", "--install"], { PIVOT_INSTALL_DIR: f.repo });
  assert.equal(checkout.status, 0, checkout.stderr);
  assert.match(checkout.stdout, /install method: source checkout/);
  symlinkSync("releases/v0.10.0", join(f.repo, "current"));
  const mixed = f.pivot(["status", "--install"], { PIVOT_INSTALL_DIR: f.repo });
  assert.equal(mixed.status, 1);
  assert.match(mixed.stderr, /keep the two in separate directories/);
});

test("uninstall requires consent and an owned stopped service, and preserves config and SQLite", (t) => {
  const f = fixture(t);
  installFirst(f);
  const launcherPath = join(f.home, ".local/bin/pivot");
  mkdirSync(join(f.home, ".local/bin"), { recursive: true });
  const target = join(f.home, "standalone launcher");
  copyFileSync(launcher, target);
  symlinkSync(target, launcherPath);
  const uninstall = (...args: string[]) => f.run(process.execPath, [launcherPath, "uninstall", ...args]);
  const config = readFileSync(f.config, "utf8");
  const calls = f.serviceCalls();
  assert.equal(uninstall().status, 2);
  assert.match(uninstall("--yes").stderr, /LaunchAgent is loaded/);
  writeFileSync(f.loaded, `${f.repo}\n`);
  assert.match(uninstall("--yes", "--stop").stderr, /does not belong/);
  writeFileSync(f.loaded, `${f.current}\n`);
  assert.equal(f.serviceCalls(), calls);
  const removed = uninstall("--yes", "--stop");
  assert.equal(removed.status, 0, removed.stderr);
  for (const path of [f.install, f.loaded, f.plist, launcherPath]) assert.equal(existsSync(path), false);
  assert.equal(existsSync(target), true);
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.deepEqual(f.rows(), ["before"]);
  assert.equal(f.serviceCalls(), `${calls}bootout\n`);
});

test("a tag moved during download is rejected before the install, settings migration or service changes", (t) => {
  const f = fixture(t);
  installFirst(f);
  const tag = "v0.11.0";
  f.publish(tag);
  f.shim("gh", `
if [ "$1" = api ]; then echo ${tag}; exit; fi
if [ "$8" = --output ]; then cat "$PUBLISHED/$3/${metadata}"; exit; fi
new="$PUBLISHED/moved"
mkdir -p "$new"
git -C "$REMOTE" tag -f "$3" v0.9.0 >&2
shift 3; while [ "$1" != --dir ]; do shift; done
git -C "$REMOTE" archive --format=tar.gz --output="$new/${archive}" v0.9.0
node --input-type=module -e 'import { readFileSync, writeFileSync } from "node:fs"; import { createHash } from "node:crypto";
  const [path, tag, commit] = process.argv.slice(1);
  const sha256 = createHash("sha256").update(readFileSync(path + "/${archive}")).digest("hex");
  writeFileSync(path + "/${metadata}", JSON.stringify({format: 1, tag, oid: commit, commit, sha256}));' "$new" ${tag} "$(git -C "$REMOTE" rev-parse v0.9.0)"
cp "$new/${archive}" "$new/${metadata}" "$2/"`);
  const before = f.serviceCalls();
  const config = readFileSync(f.config, "utf8");
  const result = f.pivot(["update"]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /no longer matches the selected tag object and commit/);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(existsSync(join(f.install, "releases", tag)), false);
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.equal(f.serviceCalls(), before);
});

test("a wrong checksum or a matching checksum over an archive from another commit is rejected", (t) => {
  const f = fixture(t);
  installFirst(f);
  const tag = "v0.11.0";
  f.publish(tag);
  const dir = join(f.published, tag);
  const before = f.serviceCalls();
  copyFileSync(join(f.published, "v0.9.0", archive), join(dir, archive));
  const mismatch = f.pivot(["update"]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /checksum mismatch/);
  const manifest = JSON.parse(readFileSync(join(dir, metadata), "utf8"));
  manifest.sha256 = createHash("sha256").update(readFileSync(join(dir, archive))).digest("hex");
  writeFileSync(join(dir, metadata), JSON.stringify(manifest));
  const wrongCommit = f.pivot(["update"]);
  assert.equal(wrongCommit.status, 1);
  assert.match(wrongCommit.stderr, /archive commit does not match/);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(f.serviceCalls(), before);
});

test("update refuses a mismatched LaunchAgent and a staged identity that differs from the remote pin", (t) => {
  const f = fixture(t);
  installFirst(f);
  const next = f.publish("v0.11.0");
  const before = f.serviceCalls();
  writeFileSync(f.loaded, `${f.repo}\n`);
  const wrong = f.pivot(["update"]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /loaded LaunchAgent does not point at/);
  assert.equal(f.serviceCalls(), before);
  writeFileSync(f.loaded, `${f.current}\n`);
  const staged = join(f.install, "releases/v0.11.0", metadata);
  writeFileSync(staged, JSON.stringify({ format: 1, tag: "v0.11.0", ...next, oid: f.stable.oid, sha256: "0".repeat(64) }));
  const moved = f.pivot(["update"]);
  assert.equal(moved.status, 1);
  assert.match(moved.stderr, /no longer matches the selected tag object and commit/);
  assert.equal(f.serviceCalls(), before);
});

test("an open log with the wrong running identity restores the old release", (t) => {
  const f = fixture(t);
  installFirst(f);
  f.publish("v0.11.0", "wrong-tag");
  const failed = f.pivot(["update"]);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /did not confirm the selected tag[\s\S]*rollback completed/);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(JSON.parse(f.pivot(["update", "--result"]).stdout).stage, "failed");
});

test("a config failure restarts the old release and a readiness failure also restores SQLite", (t) => {
  const f = fixture(t);
  installFirst(f);
  f.publish("v0.11.0", "bad-config");
  f.publish("v0.12.0", "never-open");
  const config = '{"plugins":{},"ownedBy":"operator"}\n';
  writeFileSync(f.config, config);
  const before = f.serviceCalls();
  const refused = f.pivot(["update", "v0.11.0", "--approve-migration", "v0.12.0"]);
  assert.match(refused.stderr, /approval does not match/);
  assert.equal(f.serviceCalls(), before);
  const stopped = f.pivot(["update", "v0.11.0"]);
  assert.equal(stopped.status, 78, stopped.stderr);
  assert.match(stopped.stderr, /rollback completed/);
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.deepEqual(f.rows(), ["before"]);
  const late = f.pivot(["update", "v0.12.0"]);
  assert.equal(late.status, 1);
  assert.match(late.stderr, /did not log 'pivot: open'[\s\S]*rollback completed/);
  assert.equal(readlinkSync(f.current), "releases/v0.10.0");
  assert.equal(readFileSync(f.config, "utf8"), config);
  assert.deepEqual(f.rows(), ["before"]);
  assert.deepEqual(f.rows(join(f.home, ".pivot/bot/state/telemetry.sqlite")), ["before"], "a telemetry file the failed release migrated is put back too, or the old release cannot open it");
  assert.match(f.serviceCalls(), /bootout\nbootstrap\nbootout\nbootstrap\nbootout\nbootstrap\n$/);
  const backup = late.stdout.match(/^backup: (.*)$/m)?.[1];
  assert.ok(backup);
  assert.deepEqual(f.rows(join(backup, "pivot.sqlite")), ["before"]);
  assert.deepEqual(f.rows(join(backup, "telemetry.sqlite")), ["before"]);
  for (const name of ["pivot.sqlite", "telemetry.sqlite"]) {
    assert.deepEqual(f.rows(join(backup, "isolated", name)), ["before", "failed-release-write"]);
  }
  assert.equal(JSON.parse(readFileSync(join(backup, "recovery.json"), "utf8")).phase, "restored");
});

test("a prepared install can replace a stopped legacy checkout without moving instance state", (t) => {
  const f = fixture(t);
  f.configure();
  const staging = join(f.home, "first release staging");
  f.git("clone", "--quiet", "--branch", "v0.9.0", f.repo, f.install);
  mkdirSync(join(f.home, "Library/LaunchAgents"), { recursive: true });
  const legacy = `<?xml version="1.0"?><plist version="1.0"><dict>
<key>WorkingDirectory</key><string>${f.install}</string>
<key>ProgramArguments</key><array><string>node</string><string>${f.install}/packages/host/src/supervisor-cli.ts</string></array>
</dict></plist>\n`;
  writeFileSync(f.plist, legacy);
  writeFileSync(f.loaded, `${f.install}\n`);
  const prepare = f.pivot(["install", "v0.10.0", "--prepare"], { PIVOT_INSTALL_DIR: staging });
  assert.equal(prepare.status, 0, prepare.stderr);
  assert.equal(f.serviceCalls(), "");
  assert.ok(existsSync(join(f.install, ".git")));
  assert.match(f.pivot(["install", "--prepare"]).stderr, /dedicated installation directory/);
  assert.equal(f.run("launchctl", ["bootout", `gui/${process.getuid?.()}/${f.label}`]).status, 0);
  renameSync(f.plist, `${f.plist}.legacy`);
  renameSync(f.install, `${f.install}.legacy`);
  renameSync(staging, f.install);
  const cutover = f.pivot(["install", "v0.10.0"]);
  assert.equal(cutover.status, 0, cutover.stderr);
  assert.ok(existsSync(join(`${f.install}.legacy`, ".git")));
  assert.equal(readFileSync(`${f.plist}.legacy`, "utf8"), legacy);
  assert.equal(readFileSync(f.loaded, "utf8").trim(), f.current);
  assert.deepEqual(f.rows(), ["before"]);
});

test("host commands dispatch from the active release and status distinguishes loaded, unloaded and mismatched jobs", (t) => {
  const f = fixture(t);
  installFirst(f);
  for (const args of [["setup", "example"], ["prompts"], ["check-config"], ["launchd", "print"], ["migrate", "--settings-only"]]) {
    const result = f.pivot(args);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(f.pivot(["setup", "example"], { FIXTURE_EXIT: "42" }).status, 42);
  assert.equal(f.pivot(["check-config"], { BAD_CONFIG: "1" }).status, 78);
  assert.equal(f.pivot(["launchd", "invalid"]).status, 2);
  assert.match(f.pivot(["launchd", "print"]).stdout, /\/current\/packages\/host\/src\/supervisor-cli\.ts/);
  assert.match(f.pivot(["status"]).stdout, /installed: v0\.10\.0[\s\S]*state = running[\s\S]*status \[\]/);
  assert.doesNotMatch(f.pivot(["status"], { PIVOT_HOME: "/other-instance" }).stdout, /LaunchAgent:/);
  assert.match(f.pivot(["start"]).stderr, /default instance is managed by launchd/);
  assert.match(f.pivot(["start"], { PIVOT_HOME: "/other-instance" }).stdout, /\/releases\/v0\.10\.0 \/other-instance/);
  writeFileSync(f.loaded, "/unrelated installation\n");
  assert.match(f.pivot(["status"]).stdout, /LaunchAgent: points away/);
  rmSync(f.loaded);
  assert.match(f.pivot(["status"]).stdout, /LaunchAgent: not loaded/);
});
