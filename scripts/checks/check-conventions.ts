#!/usr/bin/env node
// The coding conventions a scan can hold, so they live here instead of as prose an agent has to remember. Each rule's
// message is its whole documentation: it says what to do instead.
//
//   inline-import      no `import("x")` with a literal specifier in production code, neither `await import("x")` nor
//                      `import("x").Type`: import at the top of the file; a heavy or optional module loads through one
//                      `x.lazy.ts` file. A specifier chosen at runtime (an extension package) is not an inline import.
//   ts-directive       no `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`: fix the type, or upgrade the dependency.
//   emoji              no emoji in code or scripts (a test may feed one as input).
//   regression-name    a test file named `<n>-topic.test.ts` names `#<n>`, the issue or pull request it pins.
//   test-location      a test file lives in a `test/` folder beside `src/` (scripts and skill scripts test in place).
//   exact-pin          a registry dependency is pinned to one exact version; an internal `@pivot/*` one is `workspace:*`.
//   purpose-comment    a source file opens with a comment saying what it is for (after a shebang, if any).
//   export-doc         an exported declaration carries a `/** ... */` doc comment saying what it does or guarantees.
//
// The first six hold everywhere. The last two predate this guard in most files, so their hits are counted per file in
// check-conventions.baseline.json (scripts/ratchet.ts): a new file starts at 0, and a file's count only falls.
//
//   node scripts/check-conventions.ts            check the tree
//   node scripts/check-conventions.ts --update   lower the baseline to the tree (never raises a number or adds a key)
import { readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { trackedFiles } from "./check-doc-guards.ts";
import { type Counts, runRatchet } from "../ratchet.ts";
import { isIdent, isPunct, tokenize } from "../tokens.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASELINE = join("scripts", "checks", "check-conventions.baseline.json");

/** A rule every file holds, with no baseline. */
export type StrictRule = "inline-import" | "ts-directive" | "emoji" | "regression-name" | "test-location" | "exact-pin";
/** A rule whose hits that predate the guard are counted per file. */
export type RatchetRule = "purpose-comment" | "export-doc";

/** One hit of a strict rule. */
export interface Hit {
  readonly rule: StrictRule;
  readonly path: string;
  readonly line: number;
}

/** What each rule asks for instead, printed with every hit. */
export const HINTS: Readonly<Record<StrictRule | RatchetRule, string>> = {
  "inline-import": "import at the top of the file; load a heavy or optional module through one `x.lazy.ts` file",
  "ts-directive": "fix the type, or upgrade the dependency whose types are wrong; never silence the checker",
  emoji: "write the word instead",
  "regression-name": "name the issue or pull request the test pins, as `#<n>`, in a comment",
  "test-location": "move the test into the `test/` folder beside the `src/` it covers",
  "exact-pin": "pin a registry dependency to one exact version, and an internal `@pivot/*` one to `workspace:*`",
  "purpose-comment": "open the file with a comment saying what it is for",
  "export-doc": "give the export a one-line `/** ... */` doc comment saying what it does or guarantees",
};

const SOURCE = /\.(?:ts|tsx|mts)$/;
const PRODUCTION = /^(?:packages|extensions)\/[^/]+\/src\//;
const TEST_FILE = /\.test\.(?:ts|tsx|mts)$/;
// Scripts and skill scripts have no `src/`: their tests sit beside them.
const TEST_IN_PLACE = /^(?:scripts|\.agents\/skills\/[^/]+\/scripts)\//;
// A directive is a comment that opens with it; a string or a sentence naming one is not.
const TS_DIRECTIVE = /^\s*(?:\/\/\/?|\/\*+|\*)\s*@ts-(?:ignore|expect-error|nocheck)\b/;
const EMOJI = /\p{Emoji_Presentation}/u;
const REGRESSION = /^([1-9]\d*)-[^/]+\.test\.(?:ts|tsx|mts)$/;
const EXPORT_DECL = /^export (?:default )?(?:declare )?(?:async )?(?:abstract )?(?:function\*?|const|let|class|interface|type|enum) /;

/** The strict hits in one file, in line order. */
export function strictHits(path: string, src: string): Hit[] {
  const hits: Hit[] = [];
  if (PRODUCTION.test(path) && !path.endsWith(".lazy.ts")) {
    const { list } = tokenize(src);
    for (let i = 0; i < list.length - 1; i++) {
      // `import("x")` as a call or a type, never `.import(` (a method), the `import` of a declaration, or a specifier
      // chosen at runtime.
      const argument = list[i + 2];
      const literal = argument?.kind === "str" || (argument?.kind === "tpl" && !argument.text.includes("${"));
      if (isIdent(list[i], "import") && isPunct(list[i + 1], "(") && !isPunct(list[i - 1], ".") && literal && (isPunct(list[i + 3], ")") || isPunct(list[i + 3], ","))) {
        hits.push({ rule: "inline-import", path, line: list[i]!.line });
      }
    }
  }
  const lines = src.split("\n");
  lines.forEach((text, index) => {
    if (TS_DIRECTIVE.test(text)) hits.push({ rule: "ts-directive", path, line: index + 1 });
    if (EMOJI.test(text) && !TEST_FILE.test(path) && !path.split("/").includes("test")) hits.push({ rule: "emoji", path, line: index + 1 });
  });
  const issue = REGRESSION.exec(basename(path))?.[1];
  if (issue !== undefined && !new RegExp(`#${issue}\\b`).test(src)) hits.push({ rule: "regression-name", path, line: 1 });
  if (TEST_FILE.test(path) && !path.split("/").includes("test") && !TEST_IN_PLACE.test(path)) hits.push({ rule: "test-location", path, line: 1 });
  return hits.sort((a, b) => a.line - b.line);
}

/** The ratcheted hits in one production or script file: a missing purpose comment (0 or 1) and undocumented exports. */
export function ratchetHits(src: string): Record<RatchetRule, number> {
  const lines = src.split("\n");
  const first = lines[0]?.startsWith("#!") ? lines[1] : lines[0];
  const purpose = first !== undefined && /^\s*(?:\/\/|\/\*)/.test(first) ? 0 : 1;
  let undocumented = 0;
  let previous = "";
  for (const line of lines) {
    if (EXPORT_DECL.test(line) && !/\*\/\s*$/.test(previous)) undocumented++;
    if (line.trim() !== "") previous = line;
  }
  return { "purpose-comment": purpose, "export-doc": undocumented };
}

const NUMBER = "(?:0|[1-9][0-9]*)";
const PRERELEASE = `(?:${NUMBER}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const EXACT = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRERELEASE}(?:\\.${PRERELEASE})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/** The dependencies of one package.json that are not pinned exactly (a range, a tag, a URL). */
export function pinHits(path: string, manifest: string): Hit[] {
  const json = JSON.parse(manifest) as Record<string, Record<string, string> | undefined>;
  const hits: Hit[] = [];
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, version] of Object.entries(json[field] ?? {})) {
      if (name.startsWith("@pivot/") ? version !== "workspace:*" : !EXACT.test(version)) hits.push({ rule: "exact-pin", path, line: 1 });
    }
  }
  return hits;
}

/** Whether a tracked path is in the guard's scope: TypeScript under packages, extensions, scripts and skill scripts. */
export function inScope(path: string): boolean {
  return SOURCE.test(path) && /^(?:packages|extensions|scripts|\.agents\/skills)\//.test(path) && !path.includes("/node_modules/") && !path.endsWith(".d.ts");
}

/** Whether a path's ratcheted rules apply: production sources and the repository's scripts, not tests or fixtures. */
export function ratcheted(path: string): boolean {
  return (PRODUCTION.test(path) || /^scripts\/(?:[^/]+|checks\/[^/]+)$/.test(path)) && !TEST_FILE.test(path);
}

/** The strict hits and the ratcheted counts of a set of files. */
export function scan(files: Readonly<Record<string, string>>): { hits: Hit[]; counts: Counts } {
  const hits: Hit[] = [];
  const counts: Record<RatchetRule, Record<string, number>> = { "purpose-comment": {}, "export-doc": {} };
  for (const [path, src] of Object.entries(files)) {
    hits.push(...strictHits(path, src));
    if (!ratcheted(path)) continue;
    for (const [rule, count] of Object.entries(ratchetHits(src)) as [RatchetRule, number][]) {
      if (count > 0) counts[rule][path] = count;
    }
  }
  return { hits, counts };
}

function trackedSources(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of trackedFiles(ROOT)) if (inScope(path)) files[path] = readFileSync(join(ROOT, path), "utf8");
  return files;
}

function main(argv: readonly string[]): number {
  const update = argv.includes("--update");
  const files = trackedSources();
  const { hits, counts } = scan(files);
  for (const path of trackedFiles(ROOT)) if (/^(?:package\.json|(?:packages|extensions)\/[^/]+\/package\.json)$/.test(path)) hits.push(...pinHits(path, readFileSync(join(ROOT, path), "utf8")));
  for (const hit of hits) console.error(`${hit.path}:${hit.line}: ${hit.rule}: ${HINTS[hit.rule]}`);
  const run = runRatchet(join(ROOT, BASELINE), counts, update);
  for (const change of run.grown) console.error(`${change.key}: ${change.group} ${change.was} -> ${change.now}: ${HINTS[change.group as RatchetRule]}`);
  for (const change of run.slack) {
    console.error(
      update
        ? `${change.key}: ${change.group} baseline lowered ${change.was} -> ${change.now}`
        : `${change.key}: ${change.group} fell ${change.was} -> ${change.now}; run \`node scripts/check-conventions.ts --update\` to lower the baseline`,
    );
  }
  const failed = hits.length > 0 || run.exitCode !== 0;
  if (failed) console.error(`check:conventions FAILED (${hits.length} hit${hits.length === 1 ? "" : "s"}, ${run.grown.length + run.slack.length} baseline change${run.grown.length + run.slack.length === 1 ? "" : "s"})`);
  else console.log(`check:conventions ok: ${Object.keys(files).length} files`);
  return failed ? 1 : 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
