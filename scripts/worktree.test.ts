import assert from "node:assert/strict";
import { test } from "node:test";
import { INSTALL_ARGS, parseArgs } from "./worktree.ts";

test("the path and branch come first or around --base, which defaults to origin/dev", () => {
  assert.deepEqual(parseArgs(["../wt", "fix/x"]), { path: "../wt", branch: "fix/x", base: "origin/dev" });
  assert.deepEqual(parseArgs(["--base", "origin/main", "../wt", "fix/x"]), { path: "../wt", branch: "fix/x", base: "origin/main" });
  assert.deepEqual(parseArgs(["../wt", "fix/x", "--base", "v0.3.1"]), { path: "../wt", branch: "fix/x", base: "v0.3.1" });
  assert.equal(parseArgs(["../wt"]), undefined);
  assert.equal(parseArgs(["../wt", "fix/x", "--base"]), undefined);
  assert.equal(parseArgs(["../wt", "fix/x", "extra"]), undefined);
  assert.equal(parseArgs(["../wt", "fix/x", "--force"]), undefined);
});

// A worktree installs its checkout's lock and nothing else: not a lock it may regenerate, and not a download the shared
// store already holds.
test("the install a worktree runs is frozen against the lock and prefers the shared store", () => {
  assert.deepEqual([...INSTALL_ARGS], ["install", "--frozen-lockfile", "--prefer-offline"]);
});
