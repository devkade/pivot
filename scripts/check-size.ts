#!/usr/bin/env node
// Size ratchet: no source file and no function grows past its committed baseline, and a file or function that is not
// in the baseline stays under the limit. CODING_STANDARD.md asks a function past about 40 lines for a reason; the
// files and functions longer than that when this guard landed are listed in check-size.baseline.json with their
// length, and those numbers only fall.
//
//   node scripts/check-size.ts            check the tree against the baseline
//   node scripts/check-size.ts --update   lower the baseline to the tree (never raises a number or adds a key)
//
// A length is the count of lines from the first line to the closing brace, the measure the refactor plans use.
// Production code only: packages/*/src, extensions/*/src and the non-test scripts; tests are long by nature.
//
// A function's key is its file and its name path: `outer.inner` for a named function, the call a callback is passed to
// for an inline one (`deliver.startSpan()`), and `#2`, `#3` for repeats in source order. Renaming a function, or adding a
// callback to the same call before it, gives an existing entry a new key: the check then reports the old key as slack
// and the new one as new. Move the number to the new key by hand in the same commit; `--update` cannot tell a rename
// from a deletion and an addition, so it never moves one.
import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Counts, runRatchet } from "./ratchet.ts";
import { isIdent, isPunct, type Tokens, tokenize } from "./tokens.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join("scripts", "check-size.baseline.json");

/** A file past this many lines needs a baseline entry. */
export const FILE_LINES_LIMIT = 400;
/** A function past this many lines needs a baseline entry (CODING_STANDARD.md, "Files and functions"). */
export const FUNCTION_LINES_LIMIT = 40;

/** One function body: its name path inside the file (`outer.inner`) and its first and last line. */
export interface FunctionSpan {
  readonly name: string;
  readonly startLine: number;
  readonly endLine: number;
}

// `async (x) => {` is an arrow, not a method named async.
const NOT_METHOD_NAMES = new Set(["if", "for", "while", "switch", "catch", "with", "return", "function", "typeof", "await", "yield", "new", "delete", "void", "throw", "super", "import", "async"]);
const METHOD_MODIFIERS = new Set(["async", "static", "get", "set", "public", "private", "protected", "readonly", "override", "abstract", "*"]);
const STATEMENT_ENDS = new Set([";", "{", "}", ","]);

/** Every function with a block body in a source, named by where it sits. Arrow functions with an expression body are skipped. */
export function functionSpans(src: string): FunctionSpan[] {
  const tokens = tokenize(src);
  const { list, partner } = tokens;
  const found: { body: number; start: number; name: string }[] = [];
  for (let k = 0; k < list.length; k++) {
    const token = list[k]!;
    if (isIdent(token, "function") && !isPunct(list[k - 1], ".")) {
      let at = k + 1;
      if (isPunct(list[at], "*")) at++;
      const own = isIdent(list[at]) ? list[at]!.text : undefined;
      if (own !== undefined) at++;
      if (isPunct(list[at], "<")) at = closingAngle(tokens, at) + 1;
      const body = bodyAfterParams(tokens, at);
      if (body !== undefined) found.push({ body, start: k, name: own ?? nameBefore(tokens, k) });
    } else if (isPunct(token, "=>") && isPunct(list[k + 1], "{")) {
      const start = arrowStart(tokens, k);
      found.push({ body: k + 1, start, name: nameBefore(tokens, start) });
    } else if (isMethodName(tokens, k)) {
      let at = k + 1;
      if (isPunct(list[at], "<")) at = closingAngle(tokens, at) + 1;
      const body = bodyAfterParams(tokens, at);
      if (body !== undefined) found.push({ body, start: k, name: token.kind === "str" ? token.text.slice(1, -1) : token.text });
    }
  }
  // Name each function by the functions around it, and number repeats within one file so every key is unique.
  const spans: FunctionSpan[] = [];
  const seen = new Map<string, number>();
  found.sort((a, b) => a.body - b.body);
  for (const fn of found) {
    const outer = found.filter((o) => o !== fn && o.body < fn.body && partner[o.body]! > fn.body);
    const path = [...outer.map((o) => o.name), fn.name].join(".");
    const count = (seen.get(path) ?? 0) + 1;
    seen.set(path, count);
    spans.push({ name: count === 1 ? path : `${path}#${count}`, startLine: list[fn.start]!.line, endLine: list[partner[fn.body]!]?.line ?? list[fn.body]!.line });
  }
  return spans;
}

// A method or constructor in a class or object literal: a name, then `(` (or `<` for a generic), sitting where a member
// starts. A call statement has no block after its `)`, so bodyAfterParams turns it down.
function isMethodName({ list }: Tokens, k: number): boolean {
  const token = list[k]!;
  if (token.kind !== "ident" && token.kind !== "str") return false;
  if (NOT_METHOD_NAMES.has(token.text)) return false;
  if (!isPunct(list[k + 1], "(") && !isPunct(list[k + 1], "<")) return false;
  let before = k - 1;
  while (before >= 0 && METHOD_MODIFIERS.has(list[before]!.text)) before--;
  const prev = list[before];
  return prev === undefined || (prev.kind === "punct" && STATEMENT_ENDS.has(prev.text));
}

// The `{` of the body after a parameter list that opens at `open`, skipping a return type annotation; undefined for an
// overload or a call.
function bodyAfterParams({ list, partner }: Tokens, open: number): number | undefined {
  if (!isPunct(list[open], "(") || partner[open]! < 0) return undefined;
  let at = partner[open]! + 1;
  if (isPunct(list[at], "{")) return at;
  if (!isPunct(list[at], ":")) return undefined;
  let depth = 0;
  for (at++; at < list.length; at++) {
    const t = list[at]!;
    if (t.kind !== "punct") continue;
    if (t.text === "(" || t.text === "[" || t.text === "<") depth++;
    else if (t.text === ")" || t.text === "]" || t.text === ">") depth--;
    else if (t.text === ";" && depth === 0) return undefined;
    else if (t.text === "{") {
      if (depth > 0) {
        at = partner[at]! < 0 ? at : partner[at]!;
        continue;
      }
      const after = list[partner[at]! + 1];
      // An object type, `{ a: T } | B` or `{ a: T }[]`, is followed by more type; the body is the block after it.
      if (partner[at]! >= 0 && (isPunct(after, "{") || isPunct(after, "|") || isPunct(after, "&") || isPunct(after, "["))) {
        at = partner[at]!;
        continue;
      }
      return at;
    }
  }
  return undefined;
}

function closingAngle({ list }: Tokens, open: number): number {
  let depth = 0;
  for (let at = open; at < list.length; at++) {
    if (isPunct(list[at], "<")) depth++;
    else if (isPunct(list[at], ">") && --depth === 0) return at;
  }
  return open;
}

// The first token of an arrow function whose `=>` is at `arrow`: its parameter list or its one bare parameter, and
// an `async` before either.
function arrowStart({ list, partner }: Tokens, arrow: number): number {
  let at = arrow - 1;
  if (!isPunct(list[at], ")")) {
    // `(a): T => {`: walk back over the return type to the `)` of the parameters, at the same bracket depth.
    let probe = at;
    while (probe > 0 && !isPunct(list[probe], ")") && !STATEMENT_ENDS.has(list[probe]!.text) && !isPunct(list[probe], "=") && !isPunct(list[probe], "(")) {
      probe = isPunct(list[probe], ">") || isPunct(list[probe], "]") || isPunct(list[probe], "}") ? Math.max(0, partner[probe]! < 0 ? probe - 1 : partner[probe]! - 1) : probe - 1;
    }
    if (isPunct(list[probe], ")") && isPunct(list[probe + 1], ":")) at = probe;
  }
  if (isPunct(list[at], ")") && partner[at]! >= 0) at = partner[at]!;
  if (isPunct(list[at - 1], ">")) at = genericStart(list, at - 1);
  if (isIdent(list[at - 1], "async")) at--;
  return at;
}

function genericStart(list: Tokens["list"], close: number): number {
  let depth = 0;
  for (let at = close; at >= 0; at--) {
    if (isPunct(list[at], ">")) depth++;
    else if (isPunct(list[at], "<") && --depth === 0) return at;
  }
  return close + 1;
}

// The name a function expression starting at `start` is known by: the variable or property it is assigned to, or the
// call it is passed to (`describe()`), or "<anonymous>".
function nameBefore({ list, parent }: Tokens, start: number): string {
  const prev = list[start - 1];
  if (isPunct(prev, "=")) {
    for (let at = start - 2; at >= 0 && at >= start - 40; at--) {
      const t = list[at]!;
      if (parent[at] !== parent[start - 1]) continue;
      if (t.kind === "ident" && (t.text === "const" || t.text === "let" || t.text === "var") && isIdent(list[at + 1])) return list[at + 1]!.text;
      if (t.kind === "punct" && (t.text === ";" || t.text === "{" || t.text === "}")) break;
    }
    if (isIdent(list[start - 2])) return list[start - 2]!.text;
  }
  if (isPunct(prev, ":") && (list[start - 2]?.kind === "ident" || list[start - 2]?.kind === "str")) {
    const key = list[start - 2]!;
    return key.kind === "str" ? key.text.slice(1, -1) : key.text;
  }
  const open = parent[start] ?? -1;
  if (open >= 0 && isPunct(list[open], "(") && isIdent(list[open - 1])) return `${list[open - 1]!.text}()`;
  return "<anonymous>";
}

/** The production sources a size limit applies to, relative to `root`, sorted. */
export function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) out.push(path.split(sep).join("/"));
    }
  };
  for (const base of ["packages", "extensions"]) {
    let packages: string[];
    try {
      packages = readdirSync(join(root, base));
    } catch {
      continue;
    }
    for (const name of packages) walk(join(base, name, "src"));
  }
  for (const name of readdirSync(join(root, "scripts"), { withFileTypes: true })) {
    if (name.isFile() && name.name.endsWith(".ts") && !name.name.endsWith(".test.ts")) out.push(`scripts/${name.name}`);
  }
  return out.sort();
}

/** The files and functions of a tree past their limit, with their length: the counts the baseline ratchets. */
export function measure(root: string): Counts {
  const files: Record<string, number> = {};
  const functions: Record<string, number> = {};
  for (const file of sourceFiles(root)) {
    const src = readFileSync(join(root, file), "utf8");
    const lines = src.endsWith("\n") ? src.split("\n").length - 1 : src.split("\n").length;
    if (lines > FILE_LINES_LIMIT) files[file] = lines;
    for (const fn of functionSpans(src)) {
      const length = fn.endLine - fn.startLine + 1;
      if (length > FUNCTION_LINES_LIMIT) functions[`${file}:${fn.name}`] = length;
    }
  }
  return { files, functions };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const update = process.argv.includes("--update");
  const current = measure(ROOT);
  const run = runRatchet(join(ROOT, BASELINE), current, update);
  const limit = (group: string): number => (group === "files" ? FILE_LINES_LIMIT : FUNCTION_LINES_LIMIT);
  for (const c of run.grown) {
    const what = c.was === 0 ? `is ${c.now} lines, past the ${limit(c.group)}-line limit` : `grew to ${c.now} lines, past its baseline of ${c.was}`;
    console.error(`${c.key}: ${what}. Split it by concept, or raise its number in ${BASELINE} by hand with the reason in the commit.`);
    // A new key beside a vanished one in the same file is most often a rename (see the key note at the top).
    const file = c.key.split(":")[0];
    const gone = c.was === 0 ? run.slack.find((s) => s.group === c.group && s.now === 0 && s.key.split(":")[0] === file) : undefined;
    if (gone !== undefined) console.error(`  if it is ${gone.key} renamed or moved, move that entry's number to the new key by hand.`);
  }
  for (const c of run.slack) {
    const now = c.now === 0 ? "within the limit" : `${c.now} lines`;
    console.error(update ? `${c.key}: baseline lowered from ${c.was}, now ${now}` : `${c.key}: now ${now}, baseline ${c.was}: run \`node scripts/check-size.ts --update\` to lower it.`);
  }
  const total = (group: string): number => Object.keys(current[group] ?? {}).length;
  if (run.exitCode === 0) console.log(`check:size ok: ${total("files")} files over ${FILE_LINES_LIMIT} lines and ${total("functions")} functions over ${FUNCTION_LINES_LIMIT}, none past its baseline`);
  process.exitCode = run.exitCode;
}
