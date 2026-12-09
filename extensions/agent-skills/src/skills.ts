import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Executors' skills (`.scratch/builtin-executor/issues/01`, decisions S1-S3 in `.scratch/layout/decisions.md`): the host
// finds `SKILL.md` files, keeps the ones the person allows, and renders name, description and path into a section the
// core adds to the Executor's prompt. Skills are read by the Executor itself, with `read`; nothing is loaded or run here.
// - Everything under the Executors' own `.agents/skills/` is available: it is inside the home an Executor may write.
// - A skill from any other path (the user's `~/.agents/skills`) needs its name in `include`: those directories are shared
//   with the user's other agents, and a skill the person did not choose must not reach a Ticket. `"*"` in `include` is the
//   person choosing the whole directory; it still leaves out a skill marked `disable-model-invocation: true`, which is
//   written for a person to type, unless `include` also names it.
// - A later path wins a name clash, and the Executors' own directory comes last, so a Pivot-specific copy wins.

export interface SkillsConfig {
  readonly paths?: readonly string[];
  readonly include?: readonly string[];
}

export interface LoadedSkill {
  readonly name: string;
  readonly description: string;
  // The skill's SKILL.md, absolute, as the Executor's `read` should open it.
  readonly path: string;
  // True when it came from a shared directory rather than the Executors' own.
  readonly shared: boolean;
}

export interface LoadedSkills {
  readonly skills: readonly LoadedSkill[];
  readonly warnings: readonly string[];
}

// The user's own skills directory, then the Executors' (the caller appends that one, which must come last to win).
const DEFAULT_SKILL_PATHS = ["~/.agents/skills"] as const;
const DESCRIPTION_LIMIT = 300;
const ALL_SHARED = "*";

interface ParsedSkill {
  readonly name: string;
  readonly description: string;
  // `disable-model-invocation: true`: the skill is for a person to type, so a wildcard does not offer it.
  readonly userOnly: boolean;
}

function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

// A skill file is markdown with an optional `---` block naming it. Only name and description are read: a full YAML
// parser would be a dependency for two lines, and a malformed block must not keep a Ticket from starting.
export function parseSkillFile(text: string, fallbackName: string): ParsedSkill {
  let name = fallbackName;
  let description = "";
  let userOnly = false;
  let body = text;
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end !== -1) {
      const lines = text.slice(4, end).split("\n");
      body = text.slice(text.indexOf("\n", end + 1) + 1);
      for (let i = 0; i < lines.length; i++) {
        const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[i]!);
        if (!match) continue;
        const raw = match[2]!.trim();
        let value = raw.replace(/^["'](.*)["']$/, "$1");
        // A block scalar (`>`, `>-`, `|`, ...) carries its text on the indented lines below; the prompt shows one line,
        // so both styles fold to single spaces. A quoted `">"` is plain text, not a marker.
        if (/^[>|]([+-]?\d*|\d+[+-])(\s+#.*)?$/.test(raw)) {
          const block: string[] = [];
          while (i + 1 < lines.length && (lines[i + 1]!.trim() === "" || /^\s/.test(lines[i + 1]!))) block.push(lines[++i]!.trim());
          value = block.filter((line) => line.length > 0).join(" ");
        }
        if (match[1] === "name" && value.length > 0) name = value;
        if (match[1] === "description") description = value;
        // Read the way YAML reads a boolean (`True`, a trailing comment): a misread here would offer the skill to "*".
        if (match[1] === "disable-model-invocation") userOnly = /^true$/i.test(value.replace(/\s+#.*$/, "").replace(/^["'](.*)["']$/, "$1"));
      }
    }
  }
  if (description.length === 0) {
    const first = body.split("\n").find((line) => line.trim().length > 0 && !line.startsWith("#"));
    description = first?.trim() ?? "";
  }
  return { name, description: description.length > DESCRIPTION_LIMIT ? `${description.slice(0, DESCRIPTION_LIMIT - 1)}…` : description, userOnly };
}

async function skillsIn(dir: string, agentSkillsDir: string, include: readonly string[], warnings: string[]): Promise<LoadedSkill[]> {
  const shared = dir !== agentSkillsDir;
  // The default config allows none of the shared skills, so their files are not even read: an Executor turn must not pay
  // for a directory the person never opted into.
  if (shared && include.length === 0) return [];
  let entries: string[];
  try {
    // A link is kept for the SKILL.md read below to resolve: a skill folder kept elsewhere is linked in, and a link to a
    // file or to nothing fails that read like a folder without SKILL.md.
    const all = await readdir(dir, { withFileTypes: true });
    entries = all.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => entry.name);
  } catch (error) {
    // A default directory that does not exist is normal; an unreadable one is worth a warning.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.push(`${dir}: cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
    return [];
  }
  const found: LoadedSkill[] = [];
  for (const entry of entries.sort()) {
    const path = join(dir, entry, "SKILL.md");
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      continue; // a directory without a SKILL.md is not a skill; nor is a link to a file or to nothing
    }
    const { name, description, userOnly } = parseSkillFile(text, entry);
    if (shared && !include.includes(name) && !(include.includes(ALL_SHARED) && !userOnly)) continue;
    found.push({ name, description, path, shared });
  }
  return found;
}

// Reads every configured directory once. Called per request through the section the core renders, so a skill added while
// a Ticket runs shows up at that Ticket's next request.
export async function loadSkills(input: {
  readonly agentSkillsDir: string;
  readonly config?: SkillsConfig;
  readonly home?: string;
}): Promise<LoadedSkills> {
  const home = input.home ?? homedir();
  const include = input.config?.include ?? [];
  const paths = [...(input.config?.paths ?? DEFAULT_SKILL_PATHS), input.agentSkillsDir].map((path) => expandHome(path, home));
  const warnings: string[] = [];
  const byName = new Map<string, LoadedSkill>();
  for (const dir of paths) {
    for (const skill of await skillsIn(dir, input.agentSkillsDir, include, warnings)) {
      const previous = byName.get(skill.name);
      if (previous) warnings.push(`skill "${skill.name}": ${previous.path} is overridden by ${skill.path}`);
      byName.set(skill.name, skill);
    }
  }
  return { skills: [...byName.values()], warnings };
}

// The section text the core renders into the Executor's prompt. Empty when no skill is available, so the section is not
// added at all; the prompt cost is one line per skill. Measured for the default config in the issue record.
export function formatSkillsForPrompt(skills: readonly LoadedSkill[]): string | undefined {
  if (skills.length === 0) return undefined;
  return [
    "You have skills on disk. Read a skill's SKILL.md before the work it covers; it is the detailed instructions.",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description} (${skill.path})`),
  ].join("\n");
}

// allow-comment: in bench runs Executors never opened a skill listed only in the prompt, so the first message lists them too
export function formatSkillsForAssignment(skills: readonly LoadedSkill[]): string | undefined {
  if (skills.length === 0) return undefined;
  return [
    "Skills available for this work. Before you start, read the SKILL.md of each one that covers any part of it, and the tools, scripts and reference docs it or the request provides; then follow their procedure and use their scripts instead of redoing what they do.",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description} (${skill.path})`),
  ].join("\n");
}

// For `pnpm --filter @pivot/host run prompts`: names and paths only, never a description's body, so the output stays short.
export function describeSkills(loaded: LoadedSkills): string[] {
  const lines = loaded.skills.map((skill) => `${skill.name} (${skill.shared ? "shared" : "agent"}) ${skill.path}`);
  return [...lines, ...loaded.warnings.map((warning) => `warning: ${warning}`)];
}
