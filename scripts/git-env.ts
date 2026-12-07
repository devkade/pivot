// Git exports the repository it is working on to a hook it runs (`git rev-parse --local-env-vars` lists the names:
// GIT_DIR, GIT_INDEX_FILE and the rest). A test started under them that makes its own repository in a temporary
// directory acts on the outer one instead: from a linked worktree, `git init` there wrote core.bare=true into the
// shared checkout's config, which then refused `git status` and `git pull`, and the fixture's commit landed on the
// worktree's branch. Tests run without them, whoever starts them.
import { spawnSync } from "node:child_process";

/** `env` without every variable `git rev-parse --local-env-vars` names. Throws rather than run tests under them. */
export function withoutRepository(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const listed = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
  if (listed.status !== 0) throw new Error(`git rev-parse --local-env-vars failed: ${listed.stderr?.trim()}`);
  const local = new Set(listed.stdout.split("\n").filter((name) => name !== ""));
  return Object.fromEntries(Object.entries(env).filter(([key]) => !local.has(key)));
}
