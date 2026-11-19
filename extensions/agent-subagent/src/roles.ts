// A role is a Markdown file with a frontmatter block: what a child is told, and what it may use. Ultimate keeps
// `agents/*.md` this way (`.re0/research/ultimate.md` §1), and Pivot already reads skill files the same way without a YAML
// dependency (`extensions/agent-skills/src/skills.ts:43`, which this reuses the shape of but not the code: a skill's
// frontmatter is two keys, a role's is five and one of them is a list).
//
// A malformed file must not keep a Ticket from starting: a bad line is a warning and the rest of the file still loads,
// exactly as `parseSkillFile` treats one. The one thing that fails a role outright is a missing `name`.
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { SubagentSpec } from "@pivot/extension-api";

export interface Role {
  // The name a coordinator passes to `delegate`.
  readonly name: string;
  // One line the coordinator reads to choose: `delegate`'s description lists each role with this.
  readonly description: string;
  // The child's prompt: the body of the file, after the frontmatter.
  readonly prompt: string;
  // The rest of the spec, ready for `configure`.
  readonly tools: readonly string[];
  readonly maxTurns: number;
  readonly model?: { readonly provider: string; readonly modelId: string };
  // Where it was read from, for a warning that names the file.
  readonly path: string;
}

export interface LoadedRoles {
  readonly roles: readonly Role[];
  readonly warnings: readonly string[];
}

const DEFAULT_MAX_TURNS = 30;

type Front = Record<string, string>;

// Splits a role file into its frontmatter fields and its body. Only `key: value` lines and `key: [a, b]` are read: a
// nested map is not used by any field here, and refusing one would fail a file over a key nobody reads.
export function parseRoleFile(text: string): { readonly front: Front; readonly body: string } {
  const text2 = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const front: Front = {};
  if (!text2.startsWith("---")) return { front, body: text2 };
  const firstNewline = text2.indexOf("\n");
  if (firstNewline === -1) return { front, body: text2 };
  const end = text2.indexOf("\n---", firstNewline);
  if (end === -1) return { front, body: text2 };
  const block = text2.slice(firstNewline + 1, end);
  const afterClose = text2.indexOf("\n", end + 1);
  const body = afterClose === -1 ? "" : text2.slice(afterClose + 1);
  for (const raw of block.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    const value = match[2]!.trim();
    if (value === "") {
      // A `key:` with nothing after it is an empty value, not a nested block.
      front[key] = "";
      continue;
    }
    front[key] = value.replace(/^["'](.*)["']$/, "$1");
  }
  return { front, body };
}

// `[read, bash]`, `read, bash`, or a single name, into a trimmed list with no empties.
export function parseList(value: string): readonly string[] {
  const trimmed = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  return trimmed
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

export function roleFromText(text: string, fallbackName: string, path: string): { readonly role?: Role; readonly warnings: readonly string[] } {
  const warnings: string[] = [];
  const { front, body } = parseRoleFile(text);
  const name = (front.name ?? "").trim() || fallbackName;
  if (name === "") {
    return { warnings: [...warnings, `${path}: a role needs a name (frontmatter "name:" or the file name)`] };
  }
  const tools = parseList(front.tools ?? "");
  if (tools.length === 0) {
    warnings.push(`${path}: role "${name}" names no tools, so a child of it could do nothing; skipped`);
    return { warnings };
  }
  const maxTurnsRaw = (front.maxTurns ?? "").trim();
  let maxTurns = DEFAULT_MAX_TURNS;
  if (maxTurnsRaw !== "") {
    const parsed = Number(maxTurnsRaw);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      warnings.push(`${path}: role "${name}" has maxTurns "${maxTurnsRaw}", which is not a count of 1 or more; using ${DEFAULT_MAX_TURNS}`);
    } else {
      maxTurns = parsed;
    }
  }
  const modelRaw = (front.model ?? "").trim();
  let model: Role["model"];
  if (modelRaw !== "") {
    model = parseModel(modelRaw);
    if (model === undefined) {
      warnings.push(`${path}: role "${name}" has model "${modelRaw}" without a provider; write "provider/model". The parent's model is used`);
    }
  }
  const description = (front.description ?? "").trim() || firstParagraph(body) || name;
  return {
    role: {
      name,
      description,
      prompt: body.trim(),
      tools,
      maxTurns,
      ...(model === undefined ? {} : { model }),
      path,
    },
    warnings,
  };
}

// The first non-heading, non-empty paragraph, as a fallback description. A role with no `description:` is still usable;
// a coordinator choosing between roles needs *something* to read.
function firstParagraph(body: string): string | undefined {
  const lines = body.split("\n");
  const collected: string[] = [];
  for (const line of lines) {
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
export async function loadRoles(dir: string): Promise<LoadedRoles> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    // No directory is the normal case: a Pivot with no roles is a Pivot with no `delegate` to call.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { roles: [], warnings: [] };
    return { roles: [], warnings: [`${dir}: cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`] };
  }
  const roles: Role[] = [];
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
    const parsed = roleFromText(text, basename(file, ".md"), path);
    warnings.push(...parsed.warnings);
    if (parsed.role === undefined) continue;
    const previous = seen.get(parsed.role.name);
    if (previous !== undefined) {
      // Two files claiming one name is ambiguous at `delegate` time, where the coordinator would get whichever loaded
      // first. Refusing the second is the only answer that does not depend on file order.
      warnings.push(`${path}: role "${parsed.role.name}" is already defined by ${previous}; this one is ignored`);
      continue;
    }
    seen.set(parsed.role.name, path);
    roles.push(parsed.role);
  }
  return { roles, warnings };
}

// The specs a `delegate` tool advertises: name and description are what a coordinator chooses by; the rest is applied
// when the child is made.
export function specsOf(roles: readonly Role[]): readonly SubagentSpec[] {
  return roles.map((role) => ({
    name: role.name,
    description: role.description,
    tools: role.tools,
    maxTurns: role.maxTurns,
    ...(role.prompt === "" ? {} : { prompt: role.prompt }),
    ...(role.model === undefined ? {} : { model: role.model }),
  }));
}

// The line a coordinator reads: one per role, because `delegate`'s description is the only place it learns they exist.
export function formatRolesForPrompt(roles: readonly Role[]): string {
  if (roles.length === 0) return "";
  return `Roles you may delegate to:\n${roles.map((role) => `- ${role.name}: ${role.description}`).join("\n")}`;
}
