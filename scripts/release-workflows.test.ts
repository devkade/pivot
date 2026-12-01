import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The release gates are only real if CI runs them. These read the workflow files as text (the repo has no YAML parser
// as a dependency) and assert the two things a silent edit would break: a tag push runs the tag's gate, and a change to
// CHANGELOG.md alone runs the released-section gate — which `check.yml` skips, its `paths-ignore` naming `**/*.md`.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = (name: string): string => readFileSync(join(ROOT, ".github", "workflows", name), "utf8");

test("a release tag push runs the tag's gate, and nothing else triggers it", () => {
  const text = workflow("release.yml");
  assert.match(text, /on:\n {2}push:\n {4}tags: \["v\*\.\*\.\*"\]/, "the only trigger is a v*.*.* tag push");
  assert.match(text, /node scripts\/check-release\.ts --tag "\$GITHUB_REF_NAME"/);
  assert.match(text, /node scripts\/check-changelog\.ts --tag "\$GITHUB_REF_NAME"/);
  assert.match(text, /fetch-depth: 0/, "the gates read the tag before this one: a shallow clone has no history");
  assert.match(text, /cancel-in-progress: false/, "a release tag is never re-run into a cancellation");
});

test("the suite job runs after the cheap tag gate, not beside it", () => {
  const text = workflow("release.yml");
  assert.match(text, /check:\n {4}needs: verify/, "a tag with a wrong version does not spend 10 minutes on a suite");
  assert.match(text, /npm run check\b/);
  assert.match(text, /PIVOT_KILL_SET: all/, "deploy.sh runs every kill test; the tag is verified the same way");
});

test("the tag workflow publishes and deploys nothing", () => {
  const text = workflow("release.yml");
  // The header names deploy.sh to say it is NOT run here; what must not appear is a step that calls it.
  assert.doesNotMatch(text, /^\s+(?:run|uses):.*(?:gh release|npm publish|deploy\.sh)/m, "Pivot is private: the release is the tag, the deploy is a person's step");
  assert.match(text, /permissions:\n {2}contents: read/);
});

test("a change to CHANGELOG.md alone runs the released-section gate, because check.yml skips markdown", () => {
  const changelog = workflow("changelog.yml");
  assert.match(changelog, /paths: \["CHANGELOG\.md"\]/);
  assert.match(changelog, /node scripts\/check-changelog\.ts --base "\$BASE"/);
  assert.match(changelog, /format\('origin\/\{0\}', github\.base_ref\) \|\| github\.event\.before/, "a PR's base, or the commit a push replaced");
  assert.match(workflow("check.yml"), /\*\*\/\*\.md/, "the premise: check.yml ignores a markdown-only change");
});

test("the existing workflows still declare what docs/ci.md says they do", () => {
  const check = workflow("check.yml");
  assert.match(check, /name: check\n/);
  for (const job of ["unit:", "e2e:"]) assert.ok(check.includes(job), `check.yml still has ${job}`);
  assert.match(workflow("soak.yml"), /name: soak\n/);
});
