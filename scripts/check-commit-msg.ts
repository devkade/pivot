#!/usr/bin/env node
// The commit message shape, held by the commit-msg hook (.githooks/commit-msg) instead of a line of prose:
//
//   - the subject is `type(scope): message`; git's own subjects (a merge, a revert, a fixup) and a release commit pass;
//   - no line carries an emoji;
//   - a `feat`, `fix`, `perf` or `refactor` commit names what verified it in a `Tested:` or `Not-tested:` trailer;
//   - a `fix` that changes production code (`packages/*/src`, `extensions/*/src`) stages a test with it, or says in
//     `Not-tested:` why none can hold it.
//
// The last two were the failures a blind run of eighteen agent sessions repeated most: 13 commit messages named no
// verification and 7 of 9 fixes added no regression test, with or without a written rule asking for both.
//
//   node scripts/check-commit-msg.ts <message file>    the staged paths are read from the index
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The commit types this repository uses. */
export const TYPES: readonly string[] = ["build", "chore", "ci", "docs", "eval", "feat", "fix", "perf", "refactor", "revert", "style", "test"];

const CONVENTIONAL = new RegExp(`^(${TYPES.join("|")})(?:\\([a-z0-9][a-z0-9 ,/._-]*\\))?!?: \\S`);
const GIT_WRITTEN = /^(?:Merge |Revert "|(?:fixup|squash|amend)! |Release v\d+\.\d+\.\d+$)/;
const EMOJI = /\p{Emoji_Presentation}/u;
const VERIFIED_TYPES = new Set(["feat", "fix", "perf", "refactor"]);
const TESTED = /^Tested:\s*\S/m;
const NOT_TESTED = /^Not-tested:\s*\S/m;
const PRODUCTION = /^(?:packages|extensions)\/[^/]+\/src\//;
const TEST_PATH = /(?:^|\/)test\/|\.test\.[cm]?tsx?$/;

/** What is wrong with a commit message given the paths it stages, one line per problem; empty when it passes. */
export function commitMessageProblems(message: string, staged: readonly string[] = []): string[] {
  // Git strips comment lines after the hook runs, so they are not part of the message yet.
  const lines = message.split("\n").filter((line) => !line.startsWith("#"));
  const body = lines.join("\n");
  const subject = lines.find((line) => line.trim() !== "") ?? "";
  const problems: string[] = [];
  const type = CONVENTIONAL.exec(subject)?.[1];
  if (type === undefined && !GIT_WRITTEN.test(subject)) {
    problems.push(`subject is not \`type(scope): message\` with type one of ${TYPES.join(", ")}: ${JSON.stringify(subject)}`);
  }
  lines.forEach((line, index) => {
    if (EMOJI.test(line)) problems.push(`line ${index + 1} carries an emoji; write the word instead`);
  });
  if (type !== undefined && VERIFIED_TYPES.has(type) && !TESTED.test(body) && !NOT_TESTED.test(body)) {
    problems.push("a feat, fix, perf or refactor commit names what verified it: add a `Tested:` trailer (the test file or command and its result), or `Not-tested:` with the reason");
  }
  if (type === "fix" && staged.some((path) => PRODUCTION.test(path)) && !staged.some((path) => TEST_PATH.test(path)) && !NOT_TESTED.test(body)) {
    problems.push("a fix to production code stages the test that pins it; if no test can hold it, say why in a `Not-tested:` trailer");
  }
  return problems;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (file === undefined) {
    console.error("usage: node scripts/check-commit-msg.ts <message file>");
    process.exit(2);
  }
  const staged = execFileSync("git", ["diff", "--cached", "--name-only", "-z"], { encoding: "utf8" }).split("\0").filter((path) => path !== "");
  const problems = commitMessageProblems(readFileSync(file, "utf8"), staged);
  for (const problem of problems) console.error(`commit-msg: ${problem}`);
  process.exit(problems.length > 0 ? 1 : 0);
}
