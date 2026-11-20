#!/usr/bin/env node
// No comments: a check for the one rule the type checker and Biome cannot express.
//
// Why a check at all. A comment that restates the code rots into a lie the moment the code moves, and a reader trusts it
// more than the body. The repo's own standard is narrow (AGENTS.md: "A comment says a non-obvious why"), and this file is
// the half of that standard a machine can hold: every comment that survives is on the allow list below or carries a
// header marker.
//
// Two markers, both opt-in and deliberate:
//   - a LICENSE or GENERATED header in the first comment block, which is provenance;
//   - `// allow-comment: <reason>` on the line above a comment that states a non-obvious why. The reason is for the
//     reviewer, not the machine, so keep it short.
//
// Everything else is reported. Two modes, because the repository arrived with 4,060 comments and deleting them in one
// commit would erase the design reasons behind code no one was changing:
//   - `--baseline <file>` (the default when `scripts/no-comments.baseline.json` exists) counts offences per file and fails
//     only when one *grows*. A new file, or one that gains a comment, fails; the existing debt is listed by `--debt`.
//   - `--strict` ignores the baseline and fails on any comment. That is what to run once the debt is gone.
// Without a baseline file it behaves strictly, so a fresh checkout of a clean tree is still enforced.
import { readdir, readFile } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// Directories whose code is checked. Test files are included: a comment in a test explains a fixture as often as it lies.
const AREAS = ["packages", "extensions", "scripts"];
// The header markers that make a leading block provenance rather than explanation.
const HEADER_MARKERS = ["GENERATED", "DO NOT EDIT", "SPDX-License-Identifier", "License:", "Copyright"];
const ALLOW = "allow-comment:";
// `//` or `/*` at the start of a line, or after whitespace: a comment of its own, not a trailing note on code.
const COMMENT = /^\s*(?:\/\/|\/\*)/;
// A shebang is not a comment for this rule: it is an interpreter directive the runtime reads.
const SHEBANG = /^#!.*/;

export interface Offence {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

// Blank at the top of each comment until the reason ends. A comment region is the run of comment lines and the blank or
// `*`-prefixed lines inside a block; the reason is the sentence a reader needs.
function reasonAt(lines: readonly string[], index: number): string | undefined {
  // The marker sits on the line above the comment, and may itself sit above a blank line.
  for (let back = index - 1; back >= Math.max(0, index - 2); back -= 1) {
    const line = lines[back]?.trim() ?? "";
    if (line === "") continue;
    const at = line.indexOf(ALLOW);
    if (at === -1) return undefined;
    return line.slice(at + ALLOW.length).trim();
  }
  return undefined;
}

// Is this comment inside a leading licence/generated block?
function inHeaderBlock(lines: readonly string[], index: number): boolean {
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) return false;
  if (!COMMENT.test(lines[first] ?? "")) return false;
  const end = lines.findIndex((line, i) => i > first && line.trim() !== "" && !COMMENT.test(line));
  const stop = end === -1 ? lines.length : end;
  // The comment must sit *inside* the header block: a licence line at the top does not license every later comment.
  if (index >= stop) return false;
  const block = lines.slice(first, stop).join("\n");
  return HEADER_MARKERS.some((marker) => block.includes(marker));
}

// Every comment that survives the allow rules, in one file.
export function offencesIn(file: string, text: string): readonly Offence[] {
  const lines = text.split("\n");
  const offences: Offence[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (SHEBANG.test(line)) continue;
    if (!COMMENT.test(line)) continue;
    // The marker line is itself a comment, and it is the reason the next one is allowed, so it is never an offence.
    if (line.includes(ALLOW)) continue;
    if (inHeaderBlock(lines, index)) continue;
    if (reasonAt(lines, index) !== undefined) continue;
    offences.push({ file, line: index + 1, text: line.trim() });
  }
  return offences;
}

async function sources(dir: string, out: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true, encoding: "utf8" }) as Dirent[];
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await sources(path, out);
      continue;
    }
    if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(path);
  }
}

export async function checkTree(root: string): Promise<readonly Offence[]> {
  const files: string[] = [];
  for (const area of AREAS) await sources(join(root, area), files);
  const offences: Offence[] = [];
  for (const file of files.sort()) {
    const text = await readFile(file, "utf8");
    for (const offence of offencesIn(relative(root, file).split(sep).join("/"), text)) offences.push(offence);
  }
  return offences;
}

// One count per file, which is what a baseline stores and compares.
export function tally(offences: readonly Offence[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const offence of offences) counts[offence.file] = (counts[offence.file] ?? 0) + 1;
  return counts;
}

// The files whose comment count is above the baseline. A file absent from the baseline has no allowance at all.
export function regressions(offences: readonly Offence[], baseline: Readonly<Record<string, number>>): readonly string[] {
  return Object.entries(tally(offences))
    .filter(([file, count]) => count > (baseline[file] ?? 0))
    .map(([file]) => file)
    .sort();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const debt = args.includes("--debt");
  const offences = await checkTree(ROOT);
  const counts = tally(offences);
  const baselinePath = join(ROOT, "scripts", "no-comments.baseline.json");

  if (debt) {
    for (const [file, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`${String(count).padStart(4)} ${file}`);
    console.log(`\n${offences.length} comment(s) in ${Object.keys(counts).length} file(s).`);
    process.exit(0);
  }

  let baseline: Record<string, number> | undefined;
  if (!strict) {
    try {
      baseline = JSON.parse(await readFile(baselinePath, "utf8")) as Record<string, number>;
    } catch {
      baseline = undefined;
    }
  }

  if (baseline === undefined) {
    for (const offence of offences) console.error(`${offence.file}:${offence.line}: ${offence.text}`);
    if (offences.length > 0) {
      console.error(`\nno-comment check failed: ${offences.length} comment(s). Delete each, or justify it with \`// ${ALLOW} <reason>\`.`);
      process.exit(1);
    }
    console.log("no-comment check ok");
  } else {
    const grew = regressions(offences, baseline);
    if (grew.length > 0) {
      for (const file of grew) {
        const allowed = baseline[file] ?? 0;
        for (const offence of offences.filter((candidate) => candidate.file === file).slice(allowed)) {
          console.error(`${offence.file}:${offence.line}: ${offence.text}`);
        }
      }
      console.error(`\nno-comment check failed: ${grew.length} file(s) gained a comment. Delete it, or justify it with \`// ${ALLOW} <reason>\`.`);
      process.exit(1);
    }
    console.log(`no-comment check ok: ${offences.length} known comment(s) in ${Object.keys(baseline).length} file(s), none new`);
  }
}
