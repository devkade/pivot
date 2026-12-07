import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { privateWords, scan } from "./check-internal-config.ts";

const samples = [
  ["absolute home path", "/Users/fixture/work"],
  ["absolute home path", "/home/fixture"],
  ["absolute home path", String.raw`C:\Users\fixture\work`],
  ["private checkout", `~/${"pivot"}-prod`],
  ["private checkout", `~/src/${"pivot"}-dev`],
  ["private extension path", `~/${".pi"}/agent/extensions/pivot`],
  ["LaunchAgent label", `ai.pivot.${"dev"}`],
  ["LaunchAgent label", "ai.pivot.bot"],
  ["tailnet address", "100.127.255.254"],
  ["tailnet address", "fd7a:115c:a1e0::1234"],
  ["private hostname", "https://fixture.tailnet.ts.net:443"],
  ["private hostname", "fixture.local"],
  ["platform ID", "<@123456789012345678>"],
  ["platform ID", "https://discord.com/channels/12345678901234567/12345678901234567890"],
  ["verification run ID", "deploy-20990101-000000"],
] as const;

test("reports categories and lines without echoing the values", () => {
  const path = "docs/notes.md";
  const text = ["heading", ...samples.map(([, value]) => value)].join("\n");
  assert.deepEqual(scan(path, text), samples.map(([kind], i) => ({ path, line: i + 2, kind })));
});

test("only documented defaults and exact synthetic values are exempt at their expected paths", () => {
  assert.deepEqual(scan("packages/host/src/paths.ts", 'const label = "ai.pivot.bot";'), []);
  assert.deepEqual(scan("scripts/pivot.mjs", 'const label = "ai.pivot.bot";'), []);
  assert.deepEqual(scan("scripts/pivot.test.ts", '"launchd/ai.pivot.bot.plist.in"'), []);
  assert.equal(scan("scripts/pivot.mjs", samples[6][1]).length, 1);
  assert.equal(scan("docs/example.md", samples[7][1]).length, 1);
  assert.deepEqual(scan("extensions/messenger/test/references.test.ts", '"123456789012345678"'), []);
  assert.equal(scan("extensions/messenger/test/references.test.ts", `"${"314"}159265358979323"`).length, 1);
  assert.equal(scan("docs/example.md", samples[12][1]).length, 1);
});

test("a public name that looks internal is exempt only at the paths that quote it", () => {
  assert.deepEqual(scan("bench/bundle/make_bundle.py", '"host.docker.internal:10100"'), []);
  assert.equal(scan("bench/report.py", '"host.docker.internal:10100"').length, 1);
  assert.deepEqual(scan("bench/gate/candidates.json", '"workdir": "/home/travis"'), []);
  assert.equal(scan("bench/gate/candidates.json", '"workdir": "/home/fixture"').length, 1);
  assert.equal(scan("bench/gate/passed.json", '"workdir": "/home/travis"').length, 1);
});

test("allows placeholders, product defaults, relative paths, hashes, and non-tailnet addresses", () => {
  assert.deepEqual(scan("docs/example.md", `<install dir> $PIVOT_HOME ~/.pivot ~/.pi/agent\npackages/home/example /home/<user>/example\n203.0.113.5 100.63.0.1 100.64.999.0 100.128.0.1\nabc123456789012345678def 01234 17–20 digits\n$HOME/.local/state`), []);
});

test("the CLI checks tracked and unignored files, respects Git ignores, and never follows symlinks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pivot-internal-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  // A commit hook can set GIT_INDEX_FILE and other repository-local overrides for the caller.
  const env = { ...process.env };
  for (const key of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).trim().split("\n")) delete env[key];
  execFileSync("git", ["init", "-q", repo], { env });
  writeFileSync(join(repo, ".gitignore"), "private*\nignored.md\n");
  writeFileSync(join(repo, "private-tracked.md"), samples[0][1]);
  execFileSync("git", ["-C", repo, "add", "-f", "private-tracked.md"], { env });
  writeFileSync(join(repo, "untracked.md"), samples[11][1]);
  writeFileSync(join(repo, "ignored.md"), samples[0][1]);
  writeFileSync(join(root, "outside.txt"), samples[0][1]);
  symlinkSync("../outside.txt", join(repo, "link.md"));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./check-internal-config.ts", import.meta.url)), repo], { encoding: "utf8", env });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /private-tracked\.md:1: absolute home path/);
  assert.match(result.stdout, /untracked\.md:1: private hostname/);
  assert.doesNotMatch(result.stdout, /ignored\.md|link\.md/);
  assert.ok(!result.stdout.includes(samples[0][1]));
  assert.ok(!result.stdout.includes(samples[11][1]));
});

test("a path naming one skill in a person's own tool folder is flagged; the folder itself is a product default", () => {
  // Split so this file does not hold the shape it tests.
  const skills = "skills";
  const leaks = [`~/.agents/${skills}/fixture-mode/playbooks/a.md`, `$HOME/.claude/${skills}/fixture/SKILL.md`, `\${HOME}/.codex/${skills}/fixture`, `~\\.cursor\\${skills}\\fixture`, `~/.agents/${skills}/픽스처/SKILL.md`];
  for (const leak of leaks) assert.deepEqual(scan("docs/plan.md", `Read ${leak} first.`), [{ path: "docs/plan.md", line: 1, kind: "personal skill path" }], leak);
  assert.deepEqual(scan("docs/example.md", "Skills load from ~/.agents/skills and .agents/skills/release-tag/SKILL.md; `~/.agents/skills/` too."), []);
});

test("private words from the person's list are flagged whole, in any case, and only when a list is given", () => {
  const words = ["fixturename", "fixture-org"];
  const text = "We ran FixtureName here.\nfixture-org's bot\nfixturenames and prefixturename are other words";
  assert.deepEqual(scan("docs/notes.md", text, words), [
    { path: "docs/notes.md", line: 1, kind: "private word" },
    { path: "docs/notes.md", line: 2, kind: "private word" },
  ]);
  assert.deepEqual(scan("docs/notes.md", text), []);
});

test("the private word list is read from the file the environment names, and an absent file adds no rule", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pivot-private-words-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "words.txt");
  writeFileSync(file, "# one word per line\n\nFixtureName \nfixture-org\n");
  assert.deepEqual(privateWords({ PIVOT_PRIVATE_WORDS: file }), { file, words: ["fixturename", "fixture-org"] });
  assert.deepEqual(privateWords({ PIVOT_PRIVATE_WORDS: join(dir, "missing.txt") }), { file: join(dir, "missing.txt"), words: [] });
  assert.equal(privateWords({ XDG_CONFIG_HOME: dir }).file, join(dir, "pivot", "private-words.txt"));
});

test("the CLI applies the private word list without echoing a word, and runs unchanged without one", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pivot-internal-words-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  mkdirSync(repo);
  const env: NodeJS.ProcessEnv = { ...process.env, PIVOT_PRIVATE_WORDS: join(root, "words.txt") };
  for (const key of execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).trim().split("\n")) delete env[key];
  execFileSync("git", ["init", "-q", repo], { env });
  writeFileSync(join(repo, "plan.md"), "Ask fixturename first.\n");
  const cli = fileURLToPath(new URL("./check-internal-config.ts", import.meta.url));
  const without = spawnSync(process.execPath, [cli, repo], { encoding: "utf8", env });
  assert.equal(without.status, 0, without.stdout);
  assert.match(without.stdout, /no private word list/);
  writeFileSync(join(root, "words.txt"), "fixturename\n");
  const withList = spawnSync(process.execPath, [cli, repo], { encoding: "utf8", env });
  assert.equal(withList.status, 1, withList.stdout);
  assert.match(withList.stdout, /plan\.md:1: private word/);
  assert.ok(!withList.stdout.includes("fixturename"));
});
