// A TypeScript tokenizer for the source guards (check-tests, check-size). The installed TypeScript 7 ships no stable
// JavaScript parser API, so the guards read tokens and brackets instead of a syntax tree: enough to find calls,
// declarations and function bodies, with comments dropped and every string, template and regex kept whole.

/** One token: a name, a literal, or a punctuator, with its offset and 1-based line in the source. */
export interface Token {
  readonly kind: "ident" | "num" | "str" | "tpl" | "regex" | "punct";
  readonly text: string;
  readonly start: number;
  readonly line: number;
}

/** The tokens of a file, with each bracket's partner and each token's innermost enclosing open bracket. */
export interface Tokens {
  readonly list: readonly Token[];
  // Index of the matching bracket for every ( [ { and ) ] }; -1 when unbalanced.
  readonly partner: readonly number[];
  // Index of the innermost open bracket around each token; -1 at the top level.
  readonly parent: readonly number[];
}

// Longest first, so `===` wins over `==`. `>>` and `>>>` are left as single `>` so a generic's closing brackets stay
// separate tokens.
const PUNCTUATORS = ["...", "===", "!==", "**=", "<<=", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<"];
// A `/` after one of these starts a regex literal; after anything else it divides.
const REGEX_AFTER_PUNCT = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^", "=>", "==", "===", "!=", "!==", "&&", "||", "??", "+=", "-=", "<=", ">=", "...", "?."]);
const REGEX_AFTER_WORD = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "await", "yield"]);
const OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSE = new Set([")", "]", "}"]);

/** Splits a TypeScript source into tokens and pairs its brackets. */
export function tokenize(src: string): Tokens {
  const list: Token[] = [];
  let line = 1;
  let lineCounted = 0;
  let i = skipSpace(src, 0);
  while (i < src.length) {
    const [kind, end] = scan(src, i, list[list.length - 1]);
    for (; lineCounted < i; lineCounted++) if (src[lineCounted] === "\n") line++;
    list.push({ kind, text: src.slice(i, end), start: i, line });
    i = skipSpace(src, end);
  }
  return { list, ...pair(list) };
}

// The index of the next token at or after `i`, past whitespace and comments.
function skipSpace(src: string, i: number): number {
  while (i < src.length) {
    if (/\s/.test(src[i]!)) i++;
    else if (src.startsWith("//", i)) {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end;
    } else if (src.startsWith("/*", i)) {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
    } else break;
  }
  return i;
}

const WORD = /[A-Za-z_$][\w$]*/y;
const NUMBER = /(?:[0-9]|\.[0-9])[\w.]*/y;

// The kind and end of the token starting at `i`.
function scan(src: string, i: number, prev: Token | undefined): [Token["kind"], number] {
  const c = src[i]!;
  if (c === '"' || c === "'") {
    let end = i + 1;
    while (end < src.length && src[end] !== c && src[end] !== "\n") end += src[end] === "\\" ? 2 : 1;
    return ["str", src[end] === c ? end + 1 : end];
  }
  if (c === "`") return ["tpl", templateEnd(src, i)];
  WORD.lastIndex = i;
  if (WORD.test(src)) return ["ident", WORD.lastIndex];
  NUMBER.lastIndex = i;
  if (NUMBER.test(src)) return ["num", NUMBER.lastIndex];
  if (c === "/" && regexAllowed(prev)) return ["regex", regexEnd(src, i)];
  const multi = PUNCTUATORS.find((p) => src.startsWith(p, i) && !(p === "?." && /[0-9]/.test(src[i + 2] ?? "")));
  return ["punct", i + (multi?.length ?? 1)];
}

// The end of a regex literal starting at `start`, flags included; a `/` inside a character class does not close it.
function regexEnd(src: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < src.length && src[i] !== "\n") {
    const ch = src[i]!;
    if (ch === "\\") i += 2;
    else if (ch === "[" || ch === "]") {
      inClass = ch === "[";
      i++;
    } else if (ch === "/" && !inClass) break;
    else i++;
  }
  if (src[i] === "/") i++;
  while (i < src.length && /[a-z]/i.test(src[i]!)) i++;
  return i;
}

// The end of a template literal starting at `start`, skipping `${ ... }` substitutions with their own strings and
// nested templates.
function templateEnd(src: string, start: number): number {
  let i = start + 1;
  while (i < src.length && src[i] !== "`") {
    if (src[i] === "\\") i += 2;
    else if (src[i] === "$" && src[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        const ch = src[i]!;
        if (ch === "`") i = templateEnd(src, i);
        else if (ch === '"' || ch === "'") {
          i++;
          while (i < src.length && src[i] !== ch && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
          i++;
        } else {
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
          i++;
        }
      }
    } else i++;
  }
  return Math.min(i + 1, src.length);
}

function regexAllowed(prev: Token | undefined): boolean {
  if (prev === undefined) return true;
  if (prev.kind === "punct") return REGEX_AFTER_PUNCT.has(prev.text);
  return prev.kind === "ident" && REGEX_AFTER_WORD.has(prev.text);
}

function pair(list: readonly Token[]): { partner: number[]; parent: number[] } {
  const partner = new Array<number>(list.length).fill(-1);
  const parent = new Array<number>(list.length).fill(-1);
  const stack: number[] = [];
  for (let k = 0; k < list.length; k++) {
    const token = list[k]!;
    const isPunct = token.kind === "punct";
    if (isPunct && CLOSE.has(token.text)) {
      const open = stack.pop();
      if (open !== undefined && OPEN[list[open]!.text] === token.text) {
        partner[open] = k;
        partner[k] = open;
      }
    }
    parent[k] = stack[stack.length - 1] ?? -1;
    if (isPunct && OPEN[token.text] !== undefined) stack.push(k);
  }
  return { partner, parent };
}

/** True when the token is the punctuator `text`. */
export function isPunct(token: Token | undefined, text: string): boolean {
  return token?.kind === "punct" && token.text === text;
}

/** True when the token is the name `text`. */
export function isIdent(token: Token | undefined, text?: string): boolean {
  return token?.kind === "ident" && (text === undefined || token.text === text);
}
