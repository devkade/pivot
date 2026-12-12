#!/usr/bin/env node
// The commit message shape, held by the commit-msg hook (.githooks/commit-msg) instead of a line of prose:
//
//   - the subject is `type(scope)?: message` (scope optional); git's subjects and a release commit pass;
//   - no line carries an emoji;
//   - a `feat`, `fix`, `perf` or `refactor` commit names what verified it in a `Tested:` or `Not-tested:` trailer;
//   - a `fix` that changes production code (`packages/*/src`, `extensions/*/src`), a deletion included, stages a test
//     with it, or says in `Not-tested:` why none can hold it.
//
// The last two were the failures eighteen blind agent sessions repeated most: 13 commit messages named no verification
// and 7 of 9 fixes added no regression test. Sessions given the longer written rules missed less often, not never.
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
const TESTED = /^Tested:[ \t]*\S/m;
const NOT_TESTED = /^Not-tested:[ \t]*\S/m;
const PRODUCTION = /^(?:packages|extensions)\/[^/]+\/src\//;
const TEST_PATH = /(?:^|\/)test\/|\.test\.[cm]?tsx?$/;

/** One path a commit changed. `deleted` marks a path the commit removes: still a production change, never the test that pins it. */
export type Change = { path: string; deleted?: boolean };

/** What is wrong with a commit message given the paths it changed, one line per problem; empty when it passes. */
export function commitMessageProblems(message: string, changed: readonly Change[] = []): string[] {
  // Git strips comment lines after the hook runs, so they are not part of the message yet.
  const lines = message.split("\n").filter((line) => !line.startsWith("#"));
  const body = lines.join("\n").trim();
  const trailers = body.split(/\n[ \t]*\n/).at(-1) ?? "";
  const trailerBlock = trailers.split("\n").every((line) => /^[A-Za-z][A-Za-z-]*:/.test(line) || /^[ \t]+\S/.test(line)) ? trailers : "";
  const subject = lines.find((line) => line.trim() !== "") ?? "";
  const problems: string[] = [];
  const type = CONVENTIONAL.exec(subject)?.[1];
  if (type === undefined && !GIT_WRITTEN.test(subject)) {
    problems.push(`subject is not \`type(scope)?: message\` (scope optional) with type one of ${TYPES.join(", ")}: ${JSON.stringify(subject)}`);
  }
  lines.forEach((line, index) => {
    if (EMOJI.test(line)) problems.push(`line ${index + 1} carries an emoji; write the word instead`);
  });
  if (type !== undefined && VERIFIED_TYPES.has(type) && !TESTED.test(trailerBlock) && !NOT_TESTED.test(trailerBlock)) {
    problems.push("a feat, fix, perf or refactor commit names what verified it: add a `Tested:` trailer (the test file or command and its result), or `Not-tested:` with the reason");
  }
  if (type === "fix" && changed.some((change) => PRODUCTION.test(change.path)) && !changed.some((change) => change.deleted !== true && TEST_PATH.test(change.path)) && !NOT_TESTED.test(trailerBlock)) {
    problems.push("a fix to production code stages the test that pins it; if no test can hold it, say why in a `Not-tested:` trailer");
  }
  return problems;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" });
}

// -z name-status gives status, old path, then (for renames) destination path. A deletion is kept: removing production
// code is a production change, and the `deleted` flag keeps a removed test from counting as the test that pins it.
function changedPaths(statuses: string): Change[] {
  const fields = statuses.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i++]!;
    let path = fields[i++]!;
    if (/^[RC]/.test(status)) path = fields[i++]!;
    if (/^[AMDR]/.test(status)) changes.push(status.startsWith("D") ? { path, deleted: true } : { path });
  }
  return changes;
}

function main(argv: readonly string[]): number {
  const file = argv[0];
  if (file === undefined || (file === "--commit" && argv[1] === undefined)) {
    console.error("usage: node scripts/check-commit-msg.ts <message file> [--amend] | --commit <sha>");
    return 2;
  }
  let message: string;
  let statuses: string;
  if (file === "--commit") {
    // Resolve to a full object id before passing any caller input to git log/diff-tree.
    const sha = git("rev-parse", "--verify", "--end-of-options", `${argv[1]}^{commit}`).trim();
    if (git("rev-list", "--parents", "-n", "1", sha).trim().split(" ").length > 2) return 0;
    message = git("log", "-1", "--format=%B", sha);
    statuses = git("diff-tree", "--root", "--no-commit-id", "--name-status", "-z", "-r", "-M", sha);
  } else {
    message = readFileSync(file, "utf8");
    let base: string[] = [];
    if (argv.includes("--amend")) {
      const parents = git("rev-list", "--parents", "-n", "1", "HEAD").trim().split(" ");
      const emptyTree = execFileSync("git", ["hash-object", "-t", "tree", "--stdin"], { input: "", encoding: "utf8" }).trim();
      base = [parents[1] ?? emptyTree];
    }
    statuses = git("diff", "--cached", "--name-status", "-z", "-M", ...base);
  }
  const problems = commitMessageProblems(message, changedPaths(statuses));
  for (const problem of problems) console.error(`commit-msg: ${problem}`);
  return problems.length > 0 ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
