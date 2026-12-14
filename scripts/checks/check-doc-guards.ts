#!/usr/bin/env node
// Guards on this repository's own documents, because the growth it keeps producing is text rather than code: a plan
// or an audit that becomes a tracked folder, a document added beside the one it repeats, an instruction file that gains
// a bullet per mistake, a pointer to a file that moved. They are gates on the present, not migration tools: the tree as
// it stands passes, and the lists below are how a file that predates its guard stays.
//
//   G1 by path (P1-P5). A tracked plan, archive, capture or scratch path, a markdown file under docs/ that DOC_ALLOW
//      does not name, or a new root markdown file fails. It reads `git ls-files`, so a staged file fails at commit time.
//   G2 the instruction budget. AGENTS.md and REVIEW.md carry a committed budget of {lines, bytes, bullets, rules} in
//      scripts/instructions.baseline.json. Growth fails unless the number is raised in the same pull request, and so
//      does a file that shrank without its budget following (scripts/ratchet.ts). The `rules` count, the items under a
//      "Rules no check enforces" heading, is held at zero: a rule goes into a check or REVIEW.md, not a list an agent
//      is asked to remember.
//   G3 every repository path a document names exists.
//   G4 every routed document and repository skill is reachable from AGENTS.md.
//   G5 every selector the console naming document names is used in packages/console/src.
//   G6 instance prompt templates. A tracked `bot/AGENTS.md` or `agent/AGENTS.md` under a fixtures folder is a stand-in for
//      the person's own file, and it carries canaries only: naming a Pivot tool or rule there would put the product's
//      behaviour in a file no deployment has, where the canary it sits in proves the wrong thing. It lives here rather
//      than in a package test because `.agents/**` reaches no package (scripts/affected.ts) and a change to one of these
//      files runs `docs` and nothing else (docs.yml).
//
//   node scripts/check-doc-guards.ts            check the tree
//   node scripts/check-doc-guards.ts --update   lower the instruction budget to the tree (never raises a number)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Counts, runRatchet } from "../ratchet.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const BASELINE = join("scripts", "checks", "instructions.baseline.json");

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
  "docs/agents/issue-tracker.md",
  "docs/agents/triage-labels.md",
  "docs/architecture/console-ui-names.md",
  "docs/architecture/extension-points.md",
  "docs/architecture/execution-nodes.md",
  "docs/architecture/overview.md",
  "docs/ci.md",
  "docs/environments.md",
]);

/** The markdown at the repository root. Like DOC_ALLOW, it allows and does not require. */
export const ROOT_DOCS: ReadonlySet<string> = new Set(["AGENTS.md", "CHANGELOG.md", "GLOSSARY.md", "REVIEW.md"]);

// The rules run narrowest first, so a path gets the reason that says most about it.
export const PATH_RULES: readonly PathRule[] = [
  {
    name: "P1",
    // At any depth: a plan, an archive, a capture or a scratch folder moved out of docs/ is the same folder.
    matches: (path) => /(?:^|\/)(?:plans?|archives?|captures?|\.scratch|\.re0)\//.test(path),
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
  {
    name: "P5",
    matches: (path) => /^[^/]+\.md$/.test(path) && !ROOT_DOCS.has(path),
    reason: "a new markdown file at the root (a summary, a status, a notes file) is a doc nobody routes to; it belongs in the issue or the commit message",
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
export const INSTRUCTION_FILES: readonly string[] = ["AGENTS.md", "REVIEW.md"];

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
    out.push({ path, rule: "G6", reason: `an instance prompt template names "${named[0]}", a Pivot rule: it belongs in packages/core/prompts/** or a bundled skill, where every deployment reads it` });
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

/**
 * The repository's tracked paths, as `git ls-files` reports them: the index, so a staged file is already in the set. A
 * file deleted from the working tree but not yet staged is left out, since the guards read what is on disk.
 */
export function trackedFiles(root = ROOT): string[] {
  const list = (...args: string[]) => execFileSync("git", ["ls-files", "-z", ...args], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter((path) => path !== "");
  const deleted = new Set(list("--deleted"));
  return list().filter((path) => !deleted.has(path));
}

/** The instruction files as they are on disk, keyed by their path from the repository root. */
export function instructionContents(root = ROOT): Record<string, string> {
  const contents: Record<string, string> = {};
  // A deleted instruction file has no budget to hold; its baseline entry then reads as slack until lowered.
  for (const file of INSTRUCTION_FILES) if (existsSync(join(root, file))) contents[file] = readFileSync(join(root, file), "utf8");
  return contents;
}

// The documents whose path references G3 reads: what an agent or a person is told to open. The changelog names paths as
// they were at each release, product prompts and templates are a model's runtime text, and fixtures are test data.
const REFERENCE_EXEMPT = /^(?:CHANGELOG\.md$|packages\/[^/]+\/prompts\/|extensions\/|\.agents\/skills\/[^/]+\/fixtures\/)/;
// Preserve line numbers while discarding comments from path and route scans.
function visibleText(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
}

function references(doc: string, text: string): { line: number; target: string; paths: string[]; fragment: string; markdown: boolean }[] {
  const refs: { line: number; target: string; paths: string[]; fragment: string; markdown: boolean }[] = [];
  visibleText(text).split("\n").forEach((line, index) => {
    const add = (target: string, markdown: boolean) => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target) || /[*{}<>$|\s]/.test(target)) return;
      const [file = "", fragment = ""] = target.split("#", 2);
      const path = file.replace(/:\d+(?:-\d+)?$/, "").replace(/[.,;]+$/, "");
      if (!markdown && !path.includes("/") && !path.endsWith(".md")) return;
      const skill = /^\.agents\/skills\/[^/]+\//.exec(doc)?.[0] ?? "";
      const paths = markdown ? [path === "" ? doc : path.startsWith("/") ? path.slice(1) : join(dirname(doc), path)] : [path, join(dirname(doc), path), join(skill, path)];
      refs.push({ line: index + 1, target, paths: [...new Set(paths.map((path) => normalize(path).replace(/\/$/, "")))], fragment, markdown });
    };
    for (const match of line.matchAll(/\[[^\]]*\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/g)) add(match[1]!, true);
    for (const match of line.matchAll(/`([^`\n]+)`/g)) add(match[1]!, false);
  });
  return refs;
}

function headingSlugs(text: string): Set<string> {
  const slugs = new Set<string>();
  const lines = visibleText(text).replace(/\r\n/g, "\n").split("\n");
  let fence = "";
  for (const [index, line] of lines.entries()) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === "") fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      continue;
    }
    if (fence !== "") continue;
    const heading = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(line)?.[1]
      ?? (index > 0 && /^\s{0,3}(?:=+|-+)\s*$/.test(line) ? lines[index - 1]?.trim() : undefined);
    if (!heading) continue;
    const slug = heading.toLowerCase().replace(/<[^>]*>/g, "").replace(/[^\p{L}\p{N}\p{M}_ -]/gu, "").replace(/ /g, "-");
    let unique = slug;
    for (let suffix = 1; slugs.has(unique); suffix++) unique = `${slug}-${suffix}`;
    slugs.add(unique);
  }
  return slugs;
}

/** One document line naming a repository path that does not exist. */
export interface BrokenReference {
  readonly doc: string;
  readonly line: number;
  readonly path: string;
}

/**
 * G3: every repository path a document names exists, read from the root, from the document's own folder, or from its
 * skill's folder (a skill names its own `scripts/x.sh`). `path:12` and `path#anchor` name the file.
 */
export function brokenReferences(docs: Readonly<Record<string, string>>, exists: (path: string) => boolean): BrokenReference[] {
  const out: BrokenReference[] = [];
  for (const [doc, text] of Object.entries(docs)) {
    if (REFERENCE_EXEMPT.test(doc)) continue;
    for (const ref of references(doc, text)) {
      if (!ref.markdown && !/^(?:(?:\.\/)?(?:packages|extensions|scripts|docs|verification|\.agents|\.github|\.githooks)\/|[A-Z_]+\.md(?:#|$))/.test(ref.target)) continue;
      const path = ref.paths.find(exists);
      if (path === undefined || (path.endsWith(".md") && ref.fragment !== "" && !headingSlugs(docs[path] ?? "").has(ref.fragment))) {
        out.push({ doc, line: ref.line, path: ref.fragment === "" ? ref.target.replace(/:\d+(?:-\d+)?$/, "").replace(/[.,;]+$/, "") : ref.target });
      }
    }
  }
  return out;
}

/** The documents a reader is routed to: the root markdown and every allowed docs/ file. */
export function routedDocs(tracked: readonly string[]): string[] {
  return tracked.filter((path) => (/^[A-Z_]+\.md$/.test(path) && path !== "AGENTS.md") || DOC_ALLOW.has(path) || /^\.agents\/skills\/[^/]+\/SKILL\.md$/.test(path)).sort();
}

/** The sole root of the repository's agent documentation router. */
export function entryPoints(tracked: readonly string[]): string[] {
  return tracked.filter((path) => path === "AGENTS.md");
}

/** G4: follow Markdown links and backticked paths through all documents, starting at AGENTS.md alone. */
export function unroutedDocs(docs: Readonly<Record<string, string>>, routed: readonly string[]): string[] {
  const reached = new Set(["AGENTS.md"]);
  const queue = ["AGENTS.md"];
  while (queue.length > 0) {
    const from = queue.shift()!;
    for (const ref of references(from, docs[from] ?? "")) {
      const target = ref.paths.find((path) => path in docs);
      if (target !== undefined && !reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }
  return routed.filter((path) => !reached.has(path));
}

/** The console's naming document, whose selector column G5 holds to the page's source. */
export const CONSOLE_NAMES = "docs/architecture/console-ui-names.md";

/** G5: every class in a compound selector, and every id, must occur as a whole source token. */
export function missingSelectors(doc: string, consoleSource: string): string[] {
  const selectors = new Set<string>();
  for (const code of doc.matchAll(/`([.#][^`\n]+)`/g)) {
    for (const match of code[1]!.matchAll(/([.#])([a-zA-Z_][a-zA-Z0-9_-]*)/g)) selectors.add(match[1] === "#" ? `#${match[2]}` : match[2]!);
  }
  const tokens = new Set(consoleSource.match(/[a-zA-Z_][a-zA-Z0-9_-]*/g) ?? []);
  return [...selectors].filter((name) => !tokens.has(name.replace(/^#/, ""))).sort();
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

  const markdown = Object.fromEntries(tracked.filter((path) => path.endsWith(".md")).map((path) => [path, readFileSync(join(ROOT, path), "utf8")]));
  const all = new Set(tracked);
  const dirs = new Set(tracked.flatMap((path) => path.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  const broken = brokenReferences(markdown, (path) => all.has(path) || dirs.has(path));
  for (const ref of broken) console.error(`${ref.doc}:${ref.line}: G3 names \`${ref.path}\`, which does not exist; point at the file that owns the fact now, or delete the sentence`);
  const entries = entryPoints(tracked);
  const readable = { ...markdown, ...Object.fromEntries(entries.map((path) => [path, readFileSync(join(ROOT, path), "utf8")])) };
  const unrouted = unroutedDocs(readable, routedDocs(tracked));
  for (const path of unrouted) console.error(`${path}: G4 no document reachable from AGENTS.md names it; link it where it is needed, or delete it`);
  const consoleSource = tracked.filter((path) => path.startsWith("packages/console/src/")).map((path) => readFileSync(join(ROOT, path), "utf8")).join("\n");
  const selectors = all.has(CONSOLE_NAMES) ? missingSelectors(markdown[CONSOLE_NAMES]!, consoleSource) : [];
  for (const name of selectors) console.error(`${CONSOLE_NAMES}: G5 names the selector \`${name.startsWith("#") ? name : `.${name}`}\`, which packages/console/src does not use`);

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

  const failed = offenders.length > 0 || broken.length > 0 || unrouted.length > 0 || selectors.length > 0 || run.exitCode !== 0;
  if (offenders.some((offender) => offender.rule !== "G6")) console.error("A plan, an archive, a capture or an unlisted document: put it in the issue it belongs to, and delete the file.");
  if (offenders.some((offender) => offender.rule === "G6")) console.error("A Pivot rule in an instance prompt template: write it in packages/core/prompts/** or a bundled skill, and leave the template its canary.");
  if (failed) {
    console.error(`check:docs FAILED (${offenders.length + broken.length + unrouted.length + selectors.length} document problem(s), ${run.grown.length + run.slack.length} budget change(s))`);
  } else {
    console.log(`check:docs ok: ${tracked.length} tracked paths, ${INSTRUCTION_FILES.length} instruction files within budget`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
