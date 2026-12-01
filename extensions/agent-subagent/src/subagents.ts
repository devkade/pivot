import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { SubagentSpec } from "@pivot/extension-api";

export type LoadedSubagent = SubagentSpec & { readonly path: string };

export interface LoadedSubagents {
  readonly subagents: readonly LoadedSubagent[];
  readonly warnings: readonly string[];
}

const DEFAULT_MAX_TURNS = 30;

type Front = Record<string, string>;

export function parseFrontmatter(text: string): { readonly front: Front; readonly body: string; readonly unterminated?: true } {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const front: Front = {};
  if (!source.startsWith("---")) return { front, body: source };
  const firstNewline = source.indexOf("\n");
  if (firstNewline === -1) return { front, body: source };
  const end = source.indexOf("\n---", firstNewline);
  if (end === -1) return { front, body: source, unterminated: true };
  const block = source.slice(firstNewline + 1, end);
  const afterClose = source.indexOf("\n", end + 1);
  const body = afterClose === -1 ? "" : source.slice(afterClose + 1);
  for (const raw of block.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const [, key, rawValue] = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line) ?? [];
    if (key === undefined || rawValue === undefined) continue;
    const value = rawValue.trim();
    front[key] = value === "" ? "" : value.replace(/^["'](.*)["']$/, "$1");
  }
  return { front, body };
}

export function parseList(value: string): readonly string[] {
  return value
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map((item) => item.trim().replace(/^["'](.*)["']$/, "$1"))
    .filter((item) => item.length > 0);
}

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

export function loadSubagents(dir: string): LoadedSubagents {
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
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
      text = readFileSync(path, "utf8");
    } catch (error) {
      warnings.push(`${path}: cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
      continue;
    }
    const parsed = subagentFromText(text, basename(file, ".md"), path);
    warnings.push(...parsed.warnings);
    if (parsed.subagent === undefined) continue;
    const previous = seen.get(parsed.subagent.name);
    if (previous !== undefined) {
      warnings.push(`${path}: subagent "${parsed.subagent.name}" is already defined by ${previous}; this one is ignored`);
      continue;
    }
    seen.set(parsed.subagent.name, path);
    subagents.push(parsed.subagent);
  }
  return { subagents, warnings };
}

export function formatSubagentsForPrompt(subagents: readonly SubagentSpec[]): string {
  if (subagents.length === 0) return "";
  return `Subagents you may delegate to:\n${subagents.map((entry) => `- ${entry.name}: ${entry.description}`).join("\n")}`;
}
