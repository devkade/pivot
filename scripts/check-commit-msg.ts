#!/usr/bin/env node
// The commit message shape, held by the commit-msg hook (.githooks/commit-msg) instead of a line of prose: the subject is
// `type(scope): message`, and no line carries an emoji. Git's own subjects (a merge, a revert, a fixup) and a release
// commit pass as git and the release skill write them.
//
//   node scripts/check-commit-msg.ts <message file>
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The commit types this repository uses. */
export const TYPES: readonly string[] = ["build", "chore", "ci", "docs", "eval", "feat", "fix", "perf", "refactor", "revert", "style", "test"];

const CONVENTIONAL = new RegExp(`^(?:${TYPES.join("|")})(?:\\([a-z0-9][a-z0-9 ,/._-]*\\))?!?: \\S`);
const GIT_WRITTEN = /^(?:Merge |Revert "|(?:fixup|squash|amend)! |Release v\d+\.\d+\.\d+$)/;
const EMOJI = /\p{Emoji_Presentation}/u;

/** What is wrong with a commit message, one line per problem; empty when it passes. */
export function commitMessageProblems(message: string): string[] {
  // Git strips comment lines after the hook runs, so they are not part of the message yet.
  const lines = message.split("\n").filter((line) => !line.startsWith("#"));
  const subject = lines.find((line) => line.trim() !== "") ?? "";
  const problems: string[] = [];
  if (!CONVENTIONAL.test(subject) && !GIT_WRITTEN.test(subject)) {
    problems.push(`subject is not \`type(scope): message\` with type one of ${TYPES.join(", ")}: ${JSON.stringify(subject)}`);
  }
  lines.forEach((line, index) => {
    if (EMOJI.test(line)) problems.push(`line ${index + 1} carries an emoji; write the word instead`);
  });
  return problems;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (file === undefined) {
    console.error("usage: node scripts/check-commit-msg.ts <message file>");
    process.exit(2);
  }
  const problems = commitMessageProblems(readFileSync(file, "utf8"));
  for (const problem of problems) console.error(`commit-msg: ${problem}`);
  process.exit(problems.length > 0 ? 1 : 0);
}
