// The SWE adapters' image history: one orphan commit of the base tree, and the verifier's reset to it. Runs the
// rendered Dockerfile RUN step against a throwaway repository (no Docker) and the rendered reset script.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const here = import.meta.dirname as string;

function render(module: string, expression: string): string {
  const code = `import sys; sys.path.insert(0, ${JSON.stringify(here)}); import ${module} as m; print(${expression}, end="")`;
  return execFileSync("python3", ["-c", code], { encoding: "utf8" });
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

function fixture(): { dir: string; oldBase: string; fix: string } {
  const dir = mkdtempSync(join(tmpdir(), "bench-history-"));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "ignored.txt\n");
  writeFileSync(join(dir, "a.txt"), "answer-adjacent\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "introduces the thing");
  writeFileSync(join(dir, "a.txt"), "base\n");
  git(dir, "commit", "-qam", "base");
  const oldBase = git(dir, "rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "fixed\n");
  git(dir, "commit", "-qam", "fix");
  git(dir, "tag", "v1");
  git(dir, "remote", "add", "origin", "https://example.invalid/x.git");
  writeFileSync(join(dir, "untracked.txt"), "u\n");
  writeFileSync(join(dir, "ignored.txt"), "i\n");
  return { dir, oldBase, fix: git(dir, "rev-parse", "HEAD") };
}

for (const module of ["swebench_pro_v2", "swebench_live_multilang"]) {
  test(`${module}: the image keeps one orphan commit of the base tree`, () => {
    const { dir, oldBase, fix } = fixture();
    try {
      const run = render(module, `m.HISTORY_CUT.format(workdir=${JSON.stringify(dir)}, base_commit=${JSON.stringify(oldBase)})`);
      assert.match(run, /--orphan bench-base/);
      assert.match(run, /update-ref refs\/bench-base HEAD/);
      const script = run.replace(/^RUN /, "").replace("git config --system --add safe.directory '*'; ", "");
      const result = spawnSync("sh", ["-c", script], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(dir, "log", "--oneline").split("\n").length, 1);
      assert.equal(git(dir, "rev-list", "--all").split("\n").length, 1);
      assert.equal(git(dir, "rev-parse", "refs/bench-base"), git(dir, "rev-parse", "HEAD"));
      assert.equal(git(dir, "log", "-1", "--format=%an %s"), "bench bench base");
      for (const old of [oldBase, fix]) assert.notEqual(spawnSync("git", ["cat-file", "-t", old], { cwd: dir }).status, 0);
      assert.deepEqual(git(dir, "for-each-ref", "--format=%(refname)").split("\n").sort(), ["refs/bench-base", "refs/heads/bench-base"]);
      assert.equal(git(dir, "remote"), "");
      assert.equal(readFileSync(join(dir, "a.txt"), "utf8"), "base\n");
      assert.equal(readFileSync(join(dir, "untracked.txt"), "utf8"), "u\n");
      assert.equal(readFileSync(join(dir, "ignored.txt"), "utf8"), "i\n");
      assert.match(git(dir, "status", "--short"), /^\?\? untracked\.txt$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("swebench_pro_v2: the verifier resets to refs/bench-base, falling back to the root commit", () => {
  const { dir, oldBase } = fixture();
  try {
    const verify = render("swebench_pro_v2", `m.VERIFY.format(workdir=${JSON.stringify(dir)})`);
    assert.match(verify, /reset -q --soft refs\/bench-base/);
    assert.match(verify, /ERROR: cannot move HEAD to the base commit/);
    assert.equal(verify.includes(`--soft ${oldBase}`), false);
    assert.doesNotMatch(verify, /reset -q --soft [0-9a-f]{40}/);

    const cut = render("swebench_pro_v2", `m.HISTORY_CUT.format(workdir=${JSON.stringify(dir)}, base_commit=${JSON.stringify(oldBase)})`);
    assert.equal(spawnSync("sh", ["-c", cut.replace(/^RUN /, "").replace("git config --system --add safe.directory '*'; ", "")]).status, 0);
    const base = git(dir, "rev-parse", "HEAD");
    const script = join(dir, "..", `verify-${base.slice(0, 8)}.sh`);
    writeFileSync(script, `${verify.replace("exec bash /tests/release_test.sh", "git rev-parse HEAD")}`);
    git(dir, "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "agent commit");
    assert.notEqual(git(dir, "rev-parse", "HEAD"), base);
    assert.equal(execFileSync("bash", [script], { encoding: "utf8" }).trim(), base);
    git(dir, "update-ref", "-d", "refs/bench-base");
    assert.equal(execFileSync("bash", [script], { encoding: "utf8" }).trim(), base);
    mkdirSync(join(dir, "x"), { recursive: true });
    rmSync(script);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
