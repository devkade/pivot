#!/usr/bin/env node
// Two guards on this repository's own documents, because the growth it keeps producing is text rather than code: a plan
// or an audit that becomes a tracked folder, a document added beside the one it repeats, an instruction file that gains
// a bullet per mistake. Both are gates on the present, not migration tools: the tree as it stands passes, and the lists
// below are how a file that predates its guard stays.
//
//   G1 by path. A tracked path that is a plan, an archive or a capture, or a markdown file under docs/ that DOC_ALLOW
//      does not name, fails. It reads `git ls-files`, so a staged file fails at commit time and CI checks the same set.
//   G2 the instruction budget. AGENTS.md, REVIEW.md and CODING_STANDARD.md carry a committed budget of {lines, bytes,
//      bullets, rules} in scripts/instructions.baseline.json. Growth fails unless the number is raised in the same pull
//      request, and so does a file that shrank without its budget following, so the room cannot be spent later
//      (scripts/ratchet.ts). AGENTS.md went 4,194 B to 8,693 B in a month with nothing to stop it; this is that stop.
//   G3 instance prompt templates. A tracked `bot/AGENTS.md` or `agent/AGENTS.md` under a fixtures folder is a stand-in for
//      the person's own file, and it carries canaries only: naming a Pivot tool or rule there would put the product's
//      behaviour in a file no deployment has, where the canary it sits in proves the wrong thing. It lives here rather
//      than in a package test because `.agents/**` reaches no package (scripts/affected.ts) and a change to one of these
//      files runs `docs` and nothing else (docs.yml).
//
//   node scripts/check-doc-guards.ts            check the tree
//   node scripts/check-doc-guards.ts --update   lower the instruction budget to the tree (never raises a number)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Counts, runRatchet } from "./ratchet.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const BASELINE = join("scripts", "instructions.baseline.json");

/** One tracked path the plan/archive guard refuses, with the rule it broke and what to do instead. */
export interface Offender {
  readonly path: string;
  readonly rule: string;
  readonly reason: string;
}

interface PathRule {
  readonly name: string;
  readonly matches: (path: string) => boolean;
  readonly reason: string;
}

// The markdown under docs/ someone vouched for. A new document needs a line here, which is the whole guard: the folder
// that once held plans, captures and one-off audits cannot fill up again without a person saying, in a reviewed diff,
// that this file is one a reader of the repository wants. Deleting a document needs nothing: the list allows, it does
// not require.
export const DOC_ALLOW: ReadonlySet<string> = new Set([
  "docs/agents/domain.md",
  "docs/agents/issue-tracker.md",
  "docs/agents/triage-labels.md",
  "docs/architecture/console-ui-names.md",
  "docs/architecture/main-rich-content.md",
  "docs/architecture/overview.md",
  "docs/ci.md",
  "docs/environments.md",
  "docs/roadmap.md",
]);

// The rules run narrowest first, so a path gets the reason that says most about it.
export const PATH_RULES: readonly PathRule[] = [
  {
    name: "P1",
    matches: (path) => /^docs\/(?:plans|plan|archive)\//.test(path),
    reason: "a plan or an archive is a GitHub issue and the commit message it lands with, not a tracked folder",
  },
  {
    name: "P2",
    // Any markdown whose name ends in `plan`: `plan.md`, `rollout-plan.md`, `my_plan.md`. A rule that only matched the
    // bare name would be one rename away from useless.
    matches: (path) => /(?:^|\/)(?:[^/]*[-_.])?plan\.md$/.test(path),
    reason: "a plan file in the tree is a second tracker, and the one people forget to close",
  },
  {
    name: "P3",
    matches: (path) => /^docs\/.*-capture\.md$/.test(path),
    reason: "a captured transcript or dump is evidence for a commit or a Report, not a document a person reads",
  },
  {
    name: "P4",
    matches: (path) => /^docs\/.*\.md$/.test(path) && !DOC_ALLOW.has(path),
    reason: "a new file under docs/ needs a line in DOC_ALLOW, so the folder cannot fill with documents nobody vouched for",
  },
];

// A tracked path that matches a rule for a reason this list gives. Exact paths, never a directory: an exemption for
// everything in a folder is how the folder fills up again.
export const ALLOWED: readonly { readonly path: string; readonly reason: string }[] = [
  { path: "extensions/agent-skills/skills/report-templates/plan.md", reason: "a report template is the shape of a plan a model writes, not a plan" },
];

/** The tracked paths the plan/archive guard refuses, sorted by path. */
export function pathOffenders(tracked: readonly string[]): Offender[] {
  const allowed = new Set(ALLOWED.map((entry) => entry.path));
  const out: Offender[] = [];
  for (const path of tracked) {
    if (allowed.has(path)) continue;
    for (const rule of PATH_RULES) {
      if (rule.matches(path)) {
        out.push({ path, rule: rule.name, reason: rule.reason });
        break;
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The root instruction files whose budget the ratchet holds. */
export const INSTRUCTION_FILES: readonly string[] = ["AGENTS.md", "REVIEW.md", "CODING_STANDARD.md"];

/** The heading whose bullets are the rules this repository keeps without a check. */
export const RULES_HEADING = "## Rules no check enforces";

/** A tracked file that stands in for the person's own `bot/AGENTS.md` or `agent/AGENTS.md`: a fixture, never a document. */
export const TEMPLATE_FILE = /(?:^|\/)fixtures\/(?:.*\/)?(?:bot|agent)\/AGENTS\.md$/;

// A Pivot tool's id, or the words a Report's contract is stated in. A template that uses one is carrying the product's
// behaviour: ordinary English is why these are word-bounded and why the reason names the match.
const PIVOT_RULE = /\b(?:create_ticket|deliver|stop_ticket|read_tickets|read_health|read_entry|progress|evidence)\b|`report`|report tool/;

/** The instance prompt templates a Pivot rule was written into, sorted by path. */
export function templateOffenders(root = ROOT, tracked: readonly string[] = trackedFiles(root)): Offender[] {
  const out: Offender[] = [];
  for (const path of tracked) {
    if (!TEMPLATE_FILE.test(path)) continue;
    const named = PIVOT_RULE.exec(readFileSync(join(root, path), "utf8"));
    if (named === null) continue;
    out.push({ path, rule: "G3", reason: `an instance prompt template names "${named[0]}", a Pivot rule: it belongs in packages/core/prompts/** or a bundled skill, where every deployment reads it` });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/;
const SECTION_HEADING = /^#{1,2} /;

/**
 * One instruction file's size in the four units that grew: bytes, lines, list items anywhere, and the items of the
 * "Rules no check enforces" list, which is the list a mistake adds to.
 */
export function instructionCounts(contents: Readonly<Record<string, string>>): Counts {
  const bytes: Record<string, number> = {};
  const lines: Record<string, number> = {};
  const bullets: Record<string, number> = {};
  const rules: Record<string, number> = {};
  for (const [file, text] of Object.entries(contents)) {
    const split = text.split("\n");
    const kept = split.at(-1) === "" ? split.slice(0, -1) : split;
    bytes[file] = Buffer.byteLength(text);
    lines[file] = kept.length;
    bullets[file] = kept.filter((line) => LIST_ITEM.test(line)).length;
    rules[file] = ruleItems(kept);
  }
  return { bytes, lines, bullets, rules };
}

/** The list items of the "Rules no check enforces" section: from its heading to the next one at the same level or above. */
function ruleItems(lines: readonly string[]): number {
  const start = lines.findIndex((line) => line.trimEnd() === RULES_HEADING);
  if (start < 0) return 0;
  let count = 0;
  for (const line of lines.slice(start + 1)) {
    if (SECTION_HEADING.test(line)) break;
    if (LIST_ITEM.test(line)) count++;
  }
  return count;
}

/** Compares the tree's counts with the committed budget: growth fails, and so does slack without `--update`. */
export function runInstructionBudget(baselinePath: string, contents: Readonly<Record<string, string>>, update: boolean): ReturnType<typeof runRatchet> {
  return runRatchet(baselinePath, instructionCounts(contents), update);
}

/** The repository's tracked paths, as `git ls-files` reports them: the index, so a staged file is already in the set. */
export function trackedFiles(root = ROOT): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return out.split("\0").filter((path) => path !== "");
}

/** The instruction files as they are on disk, keyed by their path from the repository root. */
export function instructionContents(root = ROOT): Record<string, string> {
  const contents: Record<string, string> = {};
  for (const file of INSTRUCTION_FILES) contents[file] = readFileSync(join(root, file), "utf8");
  return contents;
}

const HINTS: Readonly<Record<string, string>> = {
  bytes: "delete text first; raise the number only for text that earns its place",
  lines: "delete a line rather than raise this",
  bullets: "a rule that keeps getting restated belongs in a check, not in another bullet",
  rules: "the list this budget holds is where a mistake becomes a paragraph: land it as a check instead",
};

function main(argv: readonly string[]): number {
  const update = argv.includes("--update");
  const tracked = trackedFiles();
  const offenders = [...pathOffenders(tracked), ...templateOffenders(ROOT, tracked)];
  for (const offender of offenders) console.error(`${offender.path}: ${offender.rule} ${offender.reason}`);

  const run = runInstructionBudget(join(ROOT, BASELINE), instructionContents(), update);
  for (const change of run.grown) {
    console.error(`${change.key}: ${change.group} grew past its budget, ${change.was} to ${change.now}; ${HINTS[change.group] ?? "raise the number in the same pull request"}`);
  }
  for (const change of run.slack) {
    console.error(
      update
        ? `${change.key}: ${change.group} budget lowered from ${change.was} to ${change.now}`
        : `${change.key}: ${change.group} is ${change.now} against a budget of ${change.was}; run \`node scripts/check-doc-guards.ts --update\` to lower it, so the room cannot be spent later`,
    );
  }

  const failed = offenders.length > 0 || run.exitCode !== 0;
  if (offenders.some((offender) => offender.rule !== "G3")) console.error("A plan, an archive, a capture or an unlisted document: put it in the issue it belongs to, and delete the file.");
  if (offenders.some((offender) => offender.rule === "G3")) console.error("A Pivot rule in an instance prompt template: write it in packages/core/prompts/** or a bundled skill, and leave the template its canary.");
  if (failed) {
    console.error(`check:docs FAILED (${offenders.length} path${offenders.length === 1 ? "" : "s"}, ${run.grown.length + run.slack.length} budget change${run.grown.length + run.slack.length === 1 ? "" : "s"})`);
  } else {
    console.log(`check:docs ok: ${tracked.length} tracked paths, ${INSTRUCTION_FILES.length} instruction files within budget`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
