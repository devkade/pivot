import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixtureRepo } from "./release-fixture.ts";

// Every pull request adds its line under the same Unreleased heading, so any two of them touch the same spot.
test("two pull requests adding CHANGELOG lines under one heading rebase onto each other with both lines kept", (t) => {
  const repo = fixtureRepo();
  t.after(repo.remove);
  copyFileSync(new URL("../.gitattributes", import.meta.url), join(repo.root, ".gitattributes"));
  const head = "# Changelog\n\n## Unreleased\n\n### Added\n\n";
  const base = repo.commit("base", { "CHANGELOG.md": `${head}- Older entry.\n` });
  repo.git(["checkout", "--quiet", "-b", "first"]);
  repo.commit("first", { "CHANGELOG.md": `${head}- First entry.\n- Older entry.\n` });
  repo.git(["checkout", "--quiet", "-b", "second", base]);
  repo.commit("second", { "CHANGELOG.md": `${head}- Second entry.\n- Older entry.\n` });

  // A conflict makes git exit non-zero, and the fixture's git throws with its output.
  repo.git(["rebase", "--quiet", "first"]);
  const text = repo.git(["show", "HEAD:CHANGELOG.md"]);
  assert.doesNotMatch(text, /^(<{7}|={7}|>{7})/m);
  assert.match(text, /^- First entry\.$/m);
  assert.match(text, /^- Second entry\.$/m);
  assert.match(text, /^- Older entry\.$/m);
});
