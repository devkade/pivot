// A shared repository with a linked worktree, plus a probe test file of the shape that corrupted one: a fixture that
// makes its own repository and commits into it. Run through a runner under the environment git hands a hook, the probe
// reaches the shared repository unless the runner drops it. Two runners need this (the commit hook's selection and a
// push's full unit run), so it lives here.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedGitEnv } from "./release-fixture.ts";

export interface HookFixture {
  /** The temporary directory holding everything below; `remove` deletes it. */
  readonly root: string;
  /** The repository whose config and HEAD a leaking test can rewrite. */
  readonly shared: string;
  /** A linked worktree of `shared`, where a hook that leaks its environment runs. */
  readonly worktree: string;
  /** The worktree's HEAD when the fixture was made; a leaking test's commit moves it. */
  readonly head: string;
  /** Where the probe makes its own repository. */
  readonly seed: string;
  /** git, configured enough to commit without reading anyone's global config. */
  readonly git: (...args: readonly string[]) => string;
  /** What git exports to a hook run in `worktree`. */
  readonly hook: NodeJS.ProcessEnv;
  /** The probe test file: makes a repository in `seed` and commits into it. */
  readonly probe: string;
  readonly remove: () => void;
}

export function hookFixture(): HookFixture {
  const root = mkdtempSync(join(tmpdir(), "pivot-hook-"));
  const env = isolatedGitEnv({ GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const git = (...args: readonly string[]): string =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { env, encoding: "utf8" }).trim();
  const shared = join(root, "shared");
  git("init", "-q", "-b", "dev", shared);
  git("-C", shared, "commit", "-q", "--allow-empty", "-m", "one");
  const worktree = join(root, "worktree");
  git("-C", shared, "worktree", "add", "-q", "-b", "topic", worktree);
  const gitDir = git("-C", worktree, "rev-parse", "--absolute-git-dir");
  const head = git("-C", worktree, "rev-parse", "HEAD");
  const seed = join(root, "seed");
  const probe = join(root, "probe.test.mjs");
  writeFileSync(
    probe,
    `import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
test("fixture", () => {
  const seed = ${JSON.stringify(seed)};
  mkdirSync(seed);
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: seed, stdio: "ignore" });
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "fixture");
});
`,
  );
  // NODE_TEST_CONTEXT would make the inner run report to the outer one instead of running its file.
  const { NODE_TEST_CONTEXT: _, ...outside } = env;
  const hook = { ...outside, GIT_DIR: gitDir, GIT_INDEX_FILE: join(gitDir, "index"), GIT_PREFIX: "" };
  return { root, shared, worktree, head, seed, git, hook, probe, remove: () => rmSync(root, { recursive: true, force: true }) };
}
