import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Renames Pivot's own vocabulary from "plugin" to "extension" across the checkout: the word in identifiers, strings,
// paths and prose, the `plugins/` directory, and the three packages. Run it again on a renamed checkout and it reports
// zero changes, so a reviewer can rerun it and compare instead of reading every line of the diff it produced:
//   node scripts/rename-plugin-to-extension.ts            apply
//   node scripts/rename-plugin-to-extension.ts --check    report what it would change, exit 1 if anything
// What it deliberately leaves alone is EXCLUDED and PROTECTED below, each with its reason. KEEPS_OLD_NAME is the
// migration path written after the rename: those files must name the old key, so --check skips them, while applying the
// rename to a checkout from before the rename still covers them.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface ExcludedPath {
  readonly prefix: string;
  readonly suffix?: string;
  readonly reason: string;
}

// Paths the rename never enters at all.
export const EXCLUDED: readonly ExcludedPath[] = [
  { prefix: ".re0/", reason: "earlier reasoning and research, in Korean: a record of what was thought then, not of what the code is called now" },
  { prefix: "package-lock.json", reason: "npm writes it; `npm install` regenerates the renamed workspace names" },
  { prefix: "scripts/rename-plugin-to-extension", reason: "this script and its test name both words on purpose" },
];

// Files whose path follows the rename but whose content is written by a generator, not by hand.
const GENERATED: readonly ExcludedPath[] = [{ prefix: "docs/architecture/figures/", suffix: ".svg", reason: "rendered by figures/render.mjs from the .mmd source beside it" }];

// Written after the rename, and about the old name: a --check on a renamed checkout skips them.
const KEEPS_OLD_NAME: readonly ExcludedPath[] = [
  { prefix: "packages/host/src/config.ts", reason: "the loader's refusal names the old settings key" },
  { prefix: "packages/host/src/migrate.ts", reason: "the migration that rewrites the old settings key and package names" },
  { prefix: "packages/host/test/", reason: "tests build a settings file and a change path with the old names" },
  { prefix: "packages/core/src/runtime.ts", reason: "Chord's own field name" },
  { prefix: "packages/host/src/registry.ts", reason: "Chord's own field name" },
  { prefix: "packages/extension-api/test/chord.test.ts", reason: "Chord's own field name" },
  { prefix: "docs/environments.md", reason: "the deploy procedure names the key the migration rewrites" },
  { prefix: ".agents/skills/verify-pivot/scripts/env.sh", reason: "reads a deployment that has not been upgraded yet" },
  { prefix: ".agents/skills/verify-environments/", reason: "the deploy scenario drives the migration with an old settings file" },
];

// A .scratch issue or spec that is closed is a record of what was decided then. Only open ones are renamed.
const CLOSED_STATUS = /^Status:\s*(?:resolved|wontfix|recorded)\s*$/im;

// Spans of text kept byte for byte: another project's word, not Pivot's.
const PROTECTED: readonly RegExp[] = [
  /esbuild plugin/gi, // esbuild's own API
  /@earendil-works\/[A-Za-z0-9./-]+/g, // Chord, pi-durable, pi-schema and the rest of the upstream packages
  /pi-coding-agent[A-Za-z0-9 ./-]*/g, // Pi's own extensions and sessions
  /agent-messenger/g, // the messenger library Pivot pins
];

function casedLike(match: string, replacement: string): string {
  if (match === match.toUpperCase()) return replacement.toUpperCase();
  if (match[0] === match[0]?.toUpperCase()) return `${replacement[0]?.toUpperCase()}${replacement.slice(1)}`;
  return replacement;
}

// The package is the contract the core and extensions share plus its contract tests, so it is an api, not an sdk.
// Checked before the bare word, because "plugin-sdk" must not become "extension-sdk".
function renameSdk(text: string): string {
  return text.replaceAll(/plugin-sdk/gi, (match) => (match === "plugin-sdk" ? "extension-api" : casedLike(match, "extension-api")));
}

export function renameWord(text: string): string {
  const kept: string[] = [];
  let masked = text;
  for (const pattern of PROTECTED) {
    masked = masked.replace(pattern, (match) => {
      kept.push(match);
      return `\u0000${kept.length - 1}\u0000`;
    });
  }
  const renamed = renameSdk(masked)
    .replaceAll(/plugin/gi, (match) => casedLike(match, "extension"))
    // "a plugin" became "a extension"; the article follows the new word, here and on a second run.
    .replaceAll(/\b([Aa]) extension/g, (_whole, article: string) => `${article}n extension`);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL delimits the masked spans; source text never contains it.
  return renamed.replaceAll(/\u0000(\d+)\u0000/g, (_whole, index: string) => kept[Number(index)] ?? "");
}

function matches(rules: readonly ExcludedPath[], path: string): string | undefined {
  for (const rule of rules) {
    if (!path.startsWith(rule.prefix)) continue;
    if (rule.suffix !== undefined && !path.endsWith(rule.suffix)) continue;
    return rule.reason;
  }
  return undefined;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function isText(path: string): boolean {
  const buffer = readFileSync(path);
  return !buffer.subarray(0, 8000).includes(0);
}

export function run(apply: boolean, log: (line: string) => void): number {
  const files = git("ls-files", "-z").split("\0").filter(Boolean);
  const edited: string[] = [];
  const moved: [string, string][] = [];
  const skippedRecords: string[] = [];

  for (const path of files) {
    if (matches(EXCLUDED, path) !== undefined) continue;
    const full = join(repoRoot, path);
    if (!existsSync(full) || !statSync(full).isFile() || !isText(full)) continue;
    const text = readFileSync(full, "utf8");
    if (path.startsWith(".scratch/") && CLOSED_STATUS.test(text)) {
      if (/plugin/i.test(text)) skippedRecords.push(path);
      continue;
    }
    if (!apply && matches(KEEPS_OLD_NAME, path) !== undefined) continue;
    if (matches(GENERATED, path) === undefined) {
      const renamed = renameWord(text);
      if (renamed !== text) {
        edited.push(path);
        if (apply) writeFileSync(full, renamed);
      }
    }
    const target = renameWord(path);
    if (target !== path) moved.push([path, target]);
  }

  for (const [from, to] of moved) {
    if (!apply) continue;
    const target = join(repoRoot, to);
    if (existsSync(target)) continue;
    mkdirSync(dirname(target), { recursive: true });
    git("mv", from, to);
  }

  log(`${apply ? "edited" : "would edit"} ${edited.length} file${edited.length === 1 ? "" : "s"}`);
  log(`${apply ? "renamed" : "would rename"} ${moved.length} path${moved.length === 1 ? "" : "s"}`);
  for (const [from, to] of moved) log(`  ${from} -> ${to}`);
  if (skippedRecords.length > 0) log(`left ${skippedRecords.length} closed .scratch record${skippedRecords.length === 1 ? "" : "s"} as written`);
  if (!apply) for (const rule of KEEPS_OLD_NAME) log(`names the old word on purpose: ${rule.prefix} (${rule.reason})`);
  return edited.length + moved.length;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const changes = run(!check, (line) => console.log(line));
  process.exit(check && changes > 0 ? 1 : 0);
}
