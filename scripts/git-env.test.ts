import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutRepository } from "./git-env.ts";

test("the repository variables git exports to a hook are dropped, and everything else is kept", () => {
  const env = { PATH: "/bin", GIT_DIR: "/repo/.git", GIT_INDEX_FILE: "/repo/.git/index", GIT_PREFIX: "", PIVOT_KILL_SET: "merge" };
  const kept = withoutRepository(env);
  assert.equal(kept.PATH, "/bin", "the rest of the environment survives");
  assert.equal(kept.PIVOT_KILL_SET, "merge", "a variable the runner sets itself survives");
  for (const name of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_PREFIX"]) {
    assert.equal(name in kept, false, `${name} names the outer repository and must be gone`);
  }
});

// An empty value still names the outer repository (`GIT_PREFIX=""` is what a hook gets at the work tree root), so it is
// dropped like any other, not kept as unset.
test("a repository variable set to an empty string is dropped too", () => {
  const kept = withoutRepository({ GIT_PREFIX: "", GIT_WORK_TREE: "" });
  assert.deepEqual(Object.keys(kept), []);
});

test("a git that cannot list the variables fails loudly instead of running the tests unsanitized", () => {
  const saved = process.env.PATH;
  process.env.PATH = "/nonexistent";
  try {
    assert.throws(() => withoutRepository({}), /git rev-parse --local-env-vars failed/);
  } finally {
    process.env.PATH = saved;
  }
});
