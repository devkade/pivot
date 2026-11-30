import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./release-changelog.mjs", import.meta.url));
const intro = "# Changelog\n\n## Unreleased\n\n";
const released = "### Fixed\n\n- Shipped before the previous tag.\n\n";
const previous = "## 0.2.0 — 2000-01-01\n\n";
const history = "## 0.1.0 — 1999-12-31\n\n- First release.\n";
const notes = "### Fixed\n\n- Shipped after the previous tag.\n";

function fixture(t: TestContext, tagged: string) {
  const cwd = mkdtempSync(join(tmpdir(), "pivot-changelog-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, "CHANGELOG.md");
  // A pre-commit hook exports Git's repo and index paths. The fixture must not inherit either.
  const env = { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env, stdio: "pipe" });
  git("init", "--quiet");
  writeFileSync(path, tagged);
  git("add", "CHANGELOG.md");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "Previous release");
  git("tag", "v0.2.0");
  return {
    write: (text: string) => writeFileSync(path, text),
    read: () => readFileSync(path, "utf8"),
    run: (mode: string, ...args: string[]) => spawnSync(process.execPath, [script, mode, "v0.2.0", "v0.3.0", ...args], { cwd, env, encoding: "utf8" }),
  };
}

test("release preparation moves Unreleased under the target and preserves historical sections", (t) => {
  const f = fixture(t, intro + previous + released + history);
  f.write(`${intro}${notes}\n${previous}${released}${history}`);
  const premature = f.run("check");
  assert.equal(premature.status, 1);
  assert.match(premature.stderr, /expected empty Unreleased/);
  const prepared = f.run("prepare", "2000-02-01");
  assert.equal(prepared.status, 0, prepared.stderr);
  const expected = `${intro}## 0.3.0 — 2000-02-01\n\n${notes}\n${previous}${released}${history}`;
  assert.equal(f.read(), expected);
  assert.equal(f.run("check").status, 0);
  assert.equal(f.run("prepare", "2000-02-01").status, 0);
  assert.equal(f.read(), expected);
});

test("release preparation and check reject post-tag additions to the historical version", (t) => {
  // v0.2.0 was tagged before its Unreleased notes were moved into a version section.
  const f = fixture(t, intro + released + history);
  const additions = "- Misplaced compaction fix.\n- Misplaced authority fix.\n\n";
  const misplaced = `${intro}${notes}\n${previous}${released}${additions}${history}`;
  f.write(misplaced);
  const failed = f.run("prepare", "2000-02-01");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /historical section 0\.2\.0 differs[\s\S]*Misplaced compaction fix[\s\S]*Misplaced authority fix/);
  assert.equal(f.read(), misplaced);
  f.write(`${intro}${notes}\n${additions}${previous}${released}${history}`);
  assert.equal(f.run("prepare", "2000-02-01").status, 0);
  assert.equal(f.run("check").status, 0);
  f.write(f.read().replace(previous, `${previous}- New addition after preparation.\n\n`));
  assert.equal(f.run("check").status, 1);
});
