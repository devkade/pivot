import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

function preview(afterTag: boolean) {
  const root = mkdtempSync(join(tmpdir(), "pivot-release-preview-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: root, env, encoding: "utf8" });
  const git = (...args: string[]) => {
    const result = run("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args]);
    assert.equal(result.status, 0, result.stderr);
  };
  try {
    const script = join(root, ".agents/skills/release-tag/scripts/release-preview.sh");
    mkdirSync(dirname(script), { recursive: true });
    copyFileSync(new URL("./release-preview.sh", import.meta.url), script);
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts/deploy.sh"), "#!/usr/bin/env bash\n");
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", version: "0.1.0" }));
    writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n\n## 0.1.0 — 2026-12-01\n\n- Previous release\n");
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "Release v0.1.0");
    git("tag", "v0.1.0");
    if (afterTag) git("commit", "--allow-empty", "-qm", "feat: add new behaviour");
    return run("bash", [script]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("previews commits since the last tag when Unreleased is empty", () => {
  const result = preview(true);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /feat: add new behaviour/);
  assert.match(result.stdout, /draft.*commits/i);
  assert.match(result.stdout, /RESULT  ready to propose a release/);
  assert.doesNotMatch(result.stdout, /nothing to release/);
});

test("does not propose a release with no commits since the last tag", () => {
  const result = preview(false);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /nothing to release/);
});
