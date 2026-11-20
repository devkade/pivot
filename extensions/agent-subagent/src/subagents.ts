// Subagents, read from `agents/*.md`: what a child is told and what it may use. The declaration is `SubagentSpec` — the
// contract's own type, not a parallel one — and the only thing this module adds is `path`, so a warning can name the file
// it came from. `Role` was a second name for the same fields and is gone: GLOSSARY defines **Subagent** as "a sub-agent an
// Executor Session splits work off to", and a declaration plus where it was read from is all a loader has to say.
//
// Ultimate keeps `agents/*.md` this way (`.re0/research/ultimate.md` §1), and Pivot already reads skill files the same way
// without a YAML dependency (`extensions/agent-skills/src/skills.ts:43`), whose shape this follows.
//
// A malformed file must not keep a Ticket from starting: a bad line is a warning and the rest of the file still loads.
// The one thing that fails a subagent outright is a missing name or an empty tool list.
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SubagentSpec } from "@pivot/extension-api";

// A declaration plus the file it came from. Never a second shape: every field is the contract's.
export type LoadedSubagent = SubagentSpec & { readonly path: string };

export interface LoadedSubagents {
  readonly subagents: readonly LoadedSubagent[];
  readonly warnings: readonly string[];
}

const DEFAULT_MAX_TURNS = 30;

type Front = Record<string, string>;

// Splits a file into its frontmatter fields and its body. Only `key: value` and `key: [a, b]` are read: a nested map is
// not used by any field here, and refusing one would fail a file over a key nobody reads.
export function parseFrontmatter(text: string): { readonly front: Front; readonly body: string; readonly unterminated?: true } {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const front: Front = {};
  if (!source.startsWith("---")) return { front, body: source };
  const firstNewline = source.indexOf("\n");
  if (firstNewline === -1) return { front, body: source };
  const end = source.indexOf("\n---", firstNewline);
  // An opening fence with no closing one is a typo, not a file with no frontmatter: reporting it as `unterminated` is what
  // lets the loader say so instead of shipping the fence and the `tools:` line into a child as its instructions.
  if (end === -1) return { front, body: source, unterminated: true };
  const block = source.slice(firstNewline + 1, end);
  const afterClose = source.indexOf("\n", end + 1);
  const body = afterClose === -1 ? "" : source.slice(afterClose + 1);
  for (const raw of block.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const value = match[2]!.trim();
    // A `key:` with nothing after it is an empty value, not a nested block.
    front[key] = value === "" ? "" : value.replace(/^["'](.*)["']$/, "$1");
  }
  return { front, body };
}

// `[read, bash]`, `read, bash`, or a single name, into a trimmed list with no empties.
export function parseList(value: string): readonly string[] {
  return value
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => item.trim().replace(/^["'](.*)["']$/, "$1"))
    .filter((item) => item.length > 0);
}

// `provider/model` as a person writes it. A bare model name is refused rather than guessed: which provider a bare name
// means is the host's model registry's business, and guessing would silently pick a different model.
export function parseModel(value: string): { provider: string; modelId: string } | undefined {
  const index = value.indexOf("/");
  if (index <= 0 || index === value.length - 1) return undefined;
  return { provider: value.slice(0, index), modelId: value.slice(index + 1) };
}

export function subagentFromText(
  text: string,
  fallbackName: string,
  path: string,
): { readonly subagent?: LoadedSubagent; readonly warnings: readonly string[] } {
  const warnings: string[] = [];
  const { front, body, unterminated } = parseFrontmatter(text);
  if (unterminated === true) {
    return { warnings: [...warnings, `${path}: the frontmatter block is never closed with a second "---"; the whole file would have become the prompt, so it is skipped`] };
  }
  const name = (front.name ?? "").trim() || fallbackName;
  if (name === "") {
    return { warnings: [...warnings, `${path}: a subagent needs a name (frontmatter "name:" or the file name)`] };
  }
  const tools = parseList(front.tools ?? "");
  if (tools.length === 0) {
    warnings.push(`${path}: subagent "${name}" names no tools, so a child of it could do nothing; skipped`);
    return { warnings };
  }
  const maxTurnsRaw = (front.maxTurns ?? "").trim();
  let maxTurns = DEFAULT_MAX_TURNS;
  if (maxTurnsRaw !== "") {
    const parsed = Number(maxTurnsRaw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      warnings.push(`${path}: subagent "${name}" has maxTurns "${maxTurnsRaw}", which is not a count of 1 or more; using ${DEFAULT_MAX_TURNS}`);
    } else {
      maxTurns = parsed;
    }
  }
  const modelRaw = (front.model ?? "").trim();
  let model: SubagentSpec["model"];
  if (modelRaw !== "") {
    model = parseModel(modelRaw);
    if (model === undefined) {
      warnings.push(`${path}: subagent "${name}" has model "${modelRaw}" without a provider; write "provider/model". The parent's model is used`);
    }
  }
  const description = (front.description ?? "").trim() || firstParagraph(body) || name;
  const prompt = body.trim();
  return {
    subagent: {
      name,
      description,
      tools,
      maxTurns,
      ...(prompt === "" ? {} : { prompt }),
      ...(model === undefined ? {} : { model }),
      path,
    },
    warnings,
  };
}

// The first non-heading, non-empty paragraph, as a fallback description. A subagent with no `description:` is still
// usable; a coordinator choosing between them needs *something* to read.
function firstParagraph(body: string): string | undefined {
  const collected: string[] = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") {
      if (collected.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (collected.length > 0) break;
      continue;
    }
    collected.push(trimmed);
  }
  if (collected.length === 0) return undefined;
  const text = collected.join(" ");
  return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}

// Every `*.md` in the directory, sorted by file name so the loaded order is stable across runs and filesystems.
export async function loadSubagents(dir: string): Promise<LoadedSubagents> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    // No directory is the normal case: a Pivot with no subagents is a Pivot with no `delegate` to call.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { subagents: [], warnings: [] };
    return { subagents: [], warnings: [`${dir}: cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`] };
  }
  const subagents: LoadedSubagent[] = [];
  const warnings: string[] = [];
  const seen = new Map<string, string>();
  for (const file of names) {
    const path = join(dir, file);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      warnings.push(`${path}: cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
      continue;
    }
    const parsed = subagentFromText(text, basename(file, ".md"), path);
    warnings.push(...parsed.warnings);
    if (parsed.subagent === undefined) continue;
    const previous = seen.get(parsed.subagent.name);
    if (previous !== undefined) {
      // Two files claiming one name is ambiguous at `delegate` time, where the coordinator would get whichever loaded
      // first. Refusing the second is the only answer that does not depend on file order.
      warnings.push(`${path}: subagent "${parsed.subagent.name}" is already defined by ${previous}; this one is ignored`);
      continue;
    }
    seen.set(parsed.subagent.name, path);
    subagents.push(parsed.subagent);
  }
  return { subagents, warnings };
}

// The line a coordinator reads: one per subagent, because `delegate`'s description is the only place it learns they exist.
export function formatSubagentsForPrompt(subagents: readonly SubagentSpec[]): string {
  if (subagents.length === 0) return "";
  return `Subagents you may delegate to:\n${subagents.map((entry) => `- ${entry.name}: ${entry.description}`).join("\n")}`;
}
