#!/usr/bin/env node
// Test theater guard: a test that cannot fail passes for the wrong reason, and the suite reads greener than it is.
// Two shapes are mechanical enough to catch (after Soulstream's `constant-expect` and `unwired-mock`, adapted to
// node:assert and this repo's fakes):
//
//   constant-assert  an assertion whose compared values are all constants: `assert.equal(1, 1)`, `assert.ok(true)`,
//                    or a `const` holding a literal that nothing but assertions reads.
//   unwired-fake     a fake (`createFake*`, `fake*`, `stub*`, `spy*`, `mock.fn`) that the test creates and then only
//                    drives or inspects itself: no code under test ever receives it, so asserting on it proves nothing.
//
// The hits that predate the guard are counted per file in check-tests.baseline.json; a file whose count rises fails.
//
//   node scripts/check-tests.ts            check the tree against the baseline
//   node scripts/check-tests.ts --update   lower the baseline to the tree (never raises a number or adds a key)
import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type Counts, runRatchet } from "../ratchet.ts";
import { isIdent, isPunct, type Token, type Tokens, tokenize } from "../tokens.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASELINE = join("scripts", "checks", "check-tests.baseline.json");

/** The two shapes of a test that cannot fail. */
export type TheaterRule = "constant-assert" | "unwired-fake";

/** One hit: its rule, line, and the source it points at. */
interface Theater {
  readonly rule: TheaterRule;
  readonly line: number;
  readonly text: string;
}

const HINTS: Record<TheaterRule, string> = {
  "constant-assert": "compare a value the code under test produced, or delete the assertion",
  "unwired-fake": "hand the fake to the code under test, or delete it with the assertions on it",
};

// How many leading arguments each node:assert function compares; the rest is the message.
const COMPARED: Record<string, number> = {
  assert: 1,
  ok: 1,
  equal: 2,
  notEqual: 2,
  strictEqual: 2,
  notStrictEqual: 2,
  deepEqual: 2,
  notDeepEqual: 2,
  deepStrictEqual: 2,
  notDeepStrictEqual: 2,
  partialDeepStrictEqual: 2,
  match: 2,
  doesNotMatch: 2,
};
const CONSTANT_WORDS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);
const CONSTANT_PUNCT = new Set(["(", ")", "[", "]", "{", "}", ",", ":", "+", "-", "*", "/", "%", "**", "!", "~", "<", ">", "<=", ">=", "==", "===", "!=", "!==", "&&", "||", "??"]);
const FAKE_FACTORY = /^(?:createFake|createStub|createSpy|fake|stub|spy)(?:[A-Z_$][\w$]*)?$/;
// `mock.method(target, "name")` is left out: it replaces a method on an object the code under test already holds, so
// it is wired the moment it is made.
const MOCK_FACTORY = /(?:^|\.)mock\.fn$/;
const STATEMENT_START = new Set([";", "{", "}", ")"]);
// The kit's own tests, where the fake is the code under test: driving it and asserting on it is the point there.
const FAKE_SUBJECT_TESTS = new Set(["packages/extension-api/test/fakes.test.ts"]);

/** An assertion call: the index of its `(` and its compared argument ranges, `[from, to)` in tokens. */
interface AssertCall {
  readonly open: number;
  readonly compared: readonly (readonly [number, number])[];
}

/** Every test-theater hit in one test source, in source order. */
export function findTheater(src: string): Theater[] {
  const tokens = tokenize(src);
  const lines = src.split("\n");
  const asserts = assertCalls(tokens);
  const hits: Theater[] = [];
  const at = (rule: TheaterRule, k: number): void => {
    const line = tokens.list[k]!.line;
    hits.push({ rule, line, text: lines[line - 1]!.trim() });
  };
  for (const call of asserts) if (call.compared.length > 0 && call.compared.every(([from, to]) => isConstant(tokens, from, to) || isConstantName(tokens, from, to, asserts))) at("constant-assert", call.open - 1);
  for (const k of fakeDeclarations(tokens)) if (!isWired(tokens, k, asserts)) at("unwired-fake", k);
  return hits.sort((a, b) => a.line - b.line);
}

// `assert(`, `assert.<fn>(` and `assert.strict.<fn>(` (also as `t.assert.<fn>(`), with the arguments each compares.
function assertCalls(tokens: Tokens): AssertCall[] {
  const { list, partner } = tokens;
  const calls: AssertCall[] = [];
  for (let k = 0; k < list.length; k++) {
    if (!isIdent(list[k], "assert")) continue;
    let at = k + 1;
    let fn = "assert";
    if (isPunct(list[at], ".") && isIdent(list[at + 1], "strict")) at += 2;
    if (isPunct(list[at], ".") && isIdent(list[at + 1])) {
      fn = list[at + 1]!.text;
      at += 2;
    }
    if (!isPunct(list[at], "(") || partner[at]! < 0) continue;
    const args = splitArgs(tokens, at);
    const count = COMPARED[fn];
    calls.push({ open: at, compared: count === undefined || args.length < count ? [] : args.slice(0, count) });
  }
  return calls;
}

// True when tokens [from, to) are a literal, or literals joined by operators and brackets: nothing a test computed.
function isConstant({ list, parent }: Tokens, from: number, to: number): boolean {
  if (to <= from) return false;
  for (let k = from; k < to; k++) {
    const t = list[k]!;
    if (t.kind === "num" || t.kind === "str" || t.kind === "regex") continue;
    if (t.kind === "tpl" && !t.text.includes("${")) continue;
    if (t.kind === "ident" && CONSTANT_WORDS.has(t.text)) continue;
    // An object key, or `as const`.
    if (t.kind === "ident" && isPunct(list[k + 1], ":") && isPunct(list[parent[k]!], "{")) continue;
    if (isIdent(t, "as") && isIdent(list[k + 1], "const")) {
      k++;
      continue;
    }
    if (t.kind === "punct" && CONSTANT_PUNCT.has(t.text)) continue;
    return false;
  }
  return true;
}

// True when tokens [from, to) are one name, declared once as `const name = <constant>`, that only assertions read.
function isConstantName(tokens: Tokens, from: number, to: number, asserts: readonly AssertCall[]): boolean {
  const { list } = tokens;
  if (to !== from + 1 || !isIdent(list[from])) return false;
  const name = list[from]!.text;
  const declarations = list.flatMap((t, k) => (isIdent(t, "const") && isIdent(list[k + 1], name) && isPunct(list[k + 2], "=") ? [k + 3] : []));
  if (declarations.length !== 1) return false;
  const start = declarations[0]!;
  if (!isConstant(tokens, start, initializerEnd(tokens, start))) return false;
  const comparedNames = new Set(asserts.flatMap((call) => call.compared.filter(([a, b]) => b === a + 1).map(([a]) => a)));
  return referencesOf(tokens, name, start, list.length).every((k) => comparedNames.has(k));
}

// The end of an initializer starting at `start`: the first `;` or `,` at its own bracket depth.
function initializerEnd({ list, parent }: Tokens, start: number): number {
  let k = start;
  while (k < list.length && !((isPunct(list[k], ";") || isPunct(list[k], ",")) && parent[k] === parent[start - 1])) k++;
  return k;
}

// Every read of `name` in [from, to): not a property after `.`, not an object key, not its own declaration.
function referencesOf({ list, parent }: Tokens, name: string, from: number, to: number): number[] {
  const out: number[] = [];
  for (let k = from; k < to; k++) {
    if (!isIdent(list[k], name) || isPunct(list[k - 1], ".") || isPunct(list[k - 1], "?.")) continue;
    if (isIdent(list[k - 1], "const") || isIdent(list[k - 1], "let")) continue;
    const isKey = isPunct(list[k + 1], ":") && isPunct(list[parent[k]!], "{") && (isPunct(list[k - 1], "{") || isPunct(list[k - 1], ","));
    if (!isKey) out.push(k);
  }
  return out;
}

// The name token of every `const|let name = [await] [new] <fake factory>(`.
function fakeDeclarations({ list }: Tokens): number[] {
  const out: number[] = [];
  for (let k = 0; k + 3 < list.length; k++) {
    if (!(isIdent(list[k], "const") || isIdent(list[k], "let")) || !isIdent(list[k + 1]) || !isPunct(list[k + 2], "=")) continue;
    let at = k + 3;
    while (isIdent(list[at], "await") || isIdent(list[at], "new")) at++;
    const chain: string[] = [];
    while (isIdent(list[at])) {
      chain.push(list[at]!.text);
      if (!isPunct(list[at + 1], ".")) break;
      at += 2;
    }
    if (!isPunct(list[at + 1], "(")) continue;
    if (FAKE_FACTORY.test(chain[chain.length - 1] ?? "") || MOCK_FACTORY.test(chain.join("."))) out.push(k + 1);
  }
  return out;
}

// True when some read of the fake declared at `name` hands it (or a part of it) to other code: anything but a read
// inside an assertion, or a statement that only drives the fake itself with constant arguments.
function isWired(tokens: Tokens, name: number, asserts: readonly AssertCall[]): boolean {
  const { list, partner, parent } = tokens;
  const text = list[name]!.text;
  const scopeOpen = parent[name]!;
  const scopeEnd = scopeOpen < 0 ? list.length : partner[scopeOpen]! < 0 ? list.length : partner[scopeOpen]!;
  const inTemplate = new RegExp(`\\$\\{[^}]*\\b${text.replace(/\$/g, "\\$")}\\b`);
  for (let k = name + 1; k < scopeEnd; k++) if (list[k]!.kind === "tpl" && inTemplate.test(list[k]!.text)) return true;
  const assertOpens = new Set(asserts.map((call) => call.open));
  const declarationEnd = initializerEnd(tokens, name + 2);
  for (const k of referencesOf(tokens, text, declarationEnd, scopeEnd)) {
    if (insideAny(tokens, k, assertOpens)) continue;
    if (!drivesItself(tokens, k)) return true;
  }
  return false;
}

function insideAny({ parent }: Tokens, k: number, opens: ReadonlySet<number>): boolean {
  for (let p = parent[k]!; p >= 0; p = parent[p]!) if (opens.has(p)) return true;
  return false;
}

// `fake.send("x");`, `await fake.close();`, `fake.reply = "y";`: a statement of its own that reads only the fake and
// constants. A call that passes the fake anything computed is treated as wiring, so the guard stays quiet when unsure.
function drivesItself(tokens: Tokens, k: number): boolean {
  const { list, partner, parent } = tokens;
  let before = k - 1;
  while (isIdent(list[before], "await") || isIdent(list[before], "void")) before--;
  const prev: Token | undefined = list[before];
  if (prev !== undefined && !(prev.kind === "punct" && STATEMENT_START.has(prev.text))) return false;
  let at = k + 1;
  for (;;) {
    if ((isPunct(list[at], ".") || isPunct(list[at], "?.")) && isIdent(list[at + 1])) at += 2;
    else if ((isPunct(list[at], "(") || isPunct(list[at], "[")) && partner[at]! > at) {
      const args = splitArgs(tokens, at);
      if (!args.every(([from, to]) => isConstant(tokens, from, to))) return false;
      at = partner[at]! + 1;
    } else break;
  }
  if (isPunct(list[at], "=")) return true;
  return isPunct(list[at], ";") || (isPunct(list[at], "}") && parent[at] === parent[k]);
}

function splitArgs({ list, partner, parent }: Tokens, open: number): [number, number][] {
  const args: [number, number][] = [];
  let from = open + 1;
  for (let j = open + 1; j <= partner[open]!; j++) {
    if (j === partner[open] || (isPunct(list[j], ",") && parent[j] === open)) {
      if (j > from) args.push([from, j]);
      from = j + 1;
    }
  }
  return args;
}

/** The test sources the guard reads, relative to `root`, sorted: test/ and testing/ trees and every *.test.ts. */
export function testFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, inTests: boolean): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, inTests || entry.name === "test" || entry.name === "testing");
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") && (inTests || entry.name.endsWith(".test.ts"))) out.push(path.split(sep).join("/"));
    }
  };
  for (const base of ["packages", "extensions", "scripts"]) walk(base, false);
  return out.sort();
}

/** The hits of a tree counted per rule and file: the counts the baseline ratchets. */
export function measure(root: string): Counts {
  const counts: Record<TheaterRule, Record<string, number>> = { "constant-assert": {}, "unwired-fake": {} };
  for (const file of testFiles(root)) {
    for (const hit of findTheater(readFileSync(join(root, file), "utf8"))) {
      if (hit.rule === "unwired-fake" && FAKE_SUBJECT_TESTS.has(file)) continue;
      counts[hit.rule][file] = (counts[hit.rule][file] ?? 0) + 1;
    }
  }
  return counts;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const update = process.argv.includes("--update");
  const current = measure(ROOT);
  const run = runRatchet(join(ROOT, BASELINE), current, update);
  for (const c of run.grown) {
    const rule = c.group as TheaterRule;
    console.error(`${c.key}: ${c.now} ${rule} (baseline ${c.was}); ${HINTS[rule]}:`);
    for (const hit of findTheater(readFileSync(join(ROOT, c.key), "utf8"))) if (hit.rule === rule) console.error(`  ${c.key}:${hit.line}: ${hit.text}`);
  }
  for (const c of run.slack) {
    console.error(update ? `${c.key}: ${c.group} baseline lowered from ${c.was} to ${c.now}` : `${c.key}: ${c.now} ${c.group}, baseline ${c.was}: run \`node scripts/check-tests.ts --update\` to lower it.`);
  }
  const total = (rule: TheaterRule): number => Object.values(current[rule] ?? {}).reduce((n, v) => n + v, 0);
  if (run.exitCode === 0) console.log(`check:tests ok: ${total("constant-assert")} constant-assert and ${total("unwired-fake")} unwired-fake, none past the baseline`);
  process.exitCode = run.exitCode;
}
