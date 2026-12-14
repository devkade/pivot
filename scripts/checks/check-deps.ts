import { existsSync, type Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cycleOffenders, type ImportGraph, lowerCycleBaseline } from "../import-cycles.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export type Rule = "B1" | "B2" | "B3" | "B3'" | "B4" | "B5" | "B6" | "B7" | "B9" | "B10" | "B11" | "B12" | "B13" | "B14" | "B16" | "B17" | "B18";
export interface Offender {
  readonly file: string;
  readonly line: number;
  readonly rule: Rule;
  readonly reason: string;
  readonly spec?: string;
}
export interface CheckResult {
  readonly offenders: readonly Offender[];
  readonly scanned: number;
}

const ALLOWED_BARE: RegExp[] = [/^@pivot\/extension-api(\/|$)/, /^@earendil-works\//, /^node:/];

// agent-messenger is pinned by the Discord messenger extension alone (contract S1a section 7, point 2).
// Only the outgoing text adapter needs Markdown source offsets, including bare links.
const MESSENGER_ONLY: RegExp[] = [/^agent-messenger(\/|$)/, /^micromark$/, /^micromark-extension-gfm-autolink-literal$/];

const SPEC_RE = /\b(?:from|import|require)\s*\(?\s*["']([^"'\n]+)["']/g;
// The extension naming convention: any @pivot/extension-* except the extension API, which core and the host may use.
// B1 and B2 also match every package under extensions/ by its real name (extensionPackages), whatever it is called.
const EXTENSION_PACKAGE_RE = /@pivot\/extension-(?!api(?:\/|$))/;

// B2's one exception, by file and package: `pnpm --filter @pivot/host run prompts` lists the skills an Executor would get with the skills
// extension's own loader, because no extension interface exposes that listing; the running host loads every extension
// by the package name in the settings file.
const HOST_EXTENSION_IMPORTS: readonly { readonly file: string; readonly pkg: string }[] = [
  { file: join("packages", "host", "src", "cli", "prompts-cli.ts"), pkg: "@pivot/agent-skills" },
];
const PLATFORM_WORD_RE = /discord|slack|telegram/i;
const SNOWFLAKE_RE = /\b\d{17,20}\b/;
const INSTANCE_LITERAL_RE = /\binstance\s*:\s*(["'`])(?!\1)/;
// B7: a string literal used as a key of the credential store (Pi's auth.json) or as a provider id; those come from config.json.
const CREDENTIAL_KEY_LITERAL_RE =
  /(?:\b\w*(?:cred|store|auth)\w*\s*\.\s*(?:read|modify|delete)|\.\s*(?:getAuth|getProvider|getModel|checkAuth|getAvailable))\s*\(\s*["'`]/i;
const PROVIDER_ID_LITERAL_RE = /(?:\bprovider(?:Id)?\s*:|\bcreateProvider\s*(?:<[^>]*>)?\s*\(\s*\{\s*id\s*:)\s*["'`](?!["'`])/;

// B13 reads the first `name:` of each `defineTool({...})` call in an extension's source.
const DEFINE_TOOL_NAME_ALL_RE = /defineTool\s*(?:<[^>]*>)?\s*\(\s*\{[\s\S]*?name:\s*"([^"]+)"/g;

// B3': the files naming node:sqlite or Durable's sqlite storage, the only ways to open pivot.sqlite. One file wraps
// both: the host's live write handle, the read-only snapshot a diagnostic takes, and migrate.ts's raw queries.
const SQLITE_SPEC_RE = /^node:sqlite$|^@earendil-works\/pi-durable\/storage\/sqlite\/node$/;
const SQLITE_ALLOWED = join("packages", "host", "src", "storage.ts");

// B11: the literal "operator" as a stored source id; migrate-identity.ts's one-time rewrite of a pre-03 row is the
// only place it may still appear (01, answer 3; ticket 12 finishes the rename).
const OPERATOR_LITERAL_ALLOWED = join("packages", "core", "src", "migrate-identity.ts");

// B12: the supervisor stays small and judgment-free (01, answer 5): these files import only node:* or each other.
const SUPERVISOR_FILES = new Set(["update/plan.ts", "console-page.ts", "supervisor.ts", "supervisor-child.ts", "supervisor-protocol.ts", "proxy.ts", "tailnet.ts", "log-rotate.ts"]);

// B13: the period tools stay in the core's reserved bundles (issue 13's answer); retry_ticket is not one of them
// since its deletion (01, answer 2; structure 11).
const PERIOD_TOOL_NAMES = new Set(["create_ticket", "deliver", "reply", "stop_ticket", "read_tickets", "read_health", "report", "progress"]);

// B14: the /webhooks/ prefix a webhook route is mounted under; server/webhooks.ts is the only file that spells it.
const WEBHOOK_PREFIX_ALLOWED = join("packages", "host", "src", "server", "webhooks.ts");

// B9: outside packages/core/src, Pivot state is reached only through the core API: no document family, no transaction doc, no Harness commit, no import of the core's document module.
const PIVOT_STATE_WRITE_RE = /\bdefineDoc(?:Family)?\b|\btx\s*\.\s*doc\s*\(|\bharness\s*\.\s*commit\s*\(/g;
const CORE_DOCS_MODULE_RE = /(?:^|\/)docs(?:\.[cm]?[jt]s)?$/;

// B18: the console page's layers (packages/console/src): state/ holds the store, the client and the actions with no
// DOM; lib/ holds what components share (the context, the store hooks, the class-name helper) and imports only state/;
// parts/ render into a box they are given; shells/ place the parts, one per device. A part never knows which shell it is
// in, so nothing below the shells imports one; the state imports only the state; parts, shells and lib never import the
// files beside src/ (main.tsx, app.tsx, boot.ts), which sit on top; and a shell reaches the server only through the
// actions, so it names no network primitive of its own.
const CONSOLE_SRC = join("packages", "console", "src");
const CONSOLE_LAYERS: ReadonlySet<string> = new Set(["state", "lib", "parts", "shells"]);
const CONSOLE_NETWORK_RE = /\bfetch\s*\(|\bEventSource\b|\bXMLHttpRequest\b|\bWebSocket\b|\bsendBeacon\b/g;

// B17: one owner per shared name. Each module below owns every name it exports: no other src file declares a top-level
// binding or type of that name, so a copy cannot drift from its owner. A directory entry means each of its top-level
// modules but index.ts. The extension API is the contract every package shares; the core and host modules hold the
// vocabulary (the core API, ids, period tool names, the config schema, the home layout, the supervisor protocol) another
// package would otherwise retype.
const CANONICAL_MODULES: readonly string[] = [
  "packages/extension-api/src/",
  "packages/core/src/api.ts",
  "packages/core/src/ids.ts",
  "packages/core/src/ticket-types.ts",
  "packages/core/src/tools.ts",
  "packages/host/src/config.ts",
  "packages/host/src/config-schema.ts",
  "packages/host/src/paths.ts",
  "packages/host/src/supervisor-protocol.ts",
];
// The copies B17 allows, each with its owner and the reason the owner's name cannot be imported or is implemented there.
// The list only shrinks: an allowance fails once its file no longer declares the name or its owner no longer exports it.
interface CanonicalCopy {
  readonly file: string;
  readonly name: string;
  readonly owner: string;
  readonly why: string;
}
const CANONICAL_COPIES: readonly CanonicalCopy[] = [
  { file: "packages/core/src/errors.ts", name: "CoreError", owner: "packages/core/src/api.ts", why: "the class that implements the core API's CoreError interface" },
  { file: "extensions/coding-tools/src/shell-runner.ts", name: "SHELL_JOB_OPEN", owner: "packages/core/src/tools.ts", why: "B3: an extension does not import the core" },
  { file: "packages/host/src/supervisor.ts", name: "CONFIG_EXIT_CODE", owner: "packages/host/src/config.ts", why: "B12: the supervisor imports only node:*" },
  { file: "packages/core/src/agent-settings.ts", name: "THINKING_LEVELS", owner: "packages/host/src/config.ts", why: "the core does not import the host; the list could move beside ThinkingLevel in the extension API" },
  { file: "packages/host/src/panels/models-panel.ts", name: "ThinkingLevel", owner: "packages/extension-api/src/executor.ts", why: "derived from the host's THINKING_LEVELS; the same union as the extension API's" },
  { file: "packages/host/src/server/request-kind.ts", name: "ThinkingLevel", owner: "packages/extension-api/src/executor.ts", why: "derived from the host's THINKING_LEVELS; the same union as the extension API's" },
  { file: "packages/console/src/state/types.ts", name: "SurfacePath", owner: "packages/extension-api/src/surface.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "SurfaceValue", owner: "packages/extension-api/src/surface.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "SurfaceComponent", owner: "packages/extension-api/src/surface.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "SurfaceMessage", owner: "packages/extension-api/src/surface.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "InboxHow", owner: "packages/core/src/api.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "InboxReportRef", owner: "packages/core/src/api.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "InboxMark", owner: "packages/core/src/api.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
  { file: "packages/console/src/state/types.ts", name: "InboxMarks", owner: "packages/core/src/api.ts", why: "B18: the console state layer imports only itself, so the page's wire shape is copied" },
];
const EXPORTED_DECLARATION_RE = /^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
const TOP_LEVEL_DECLARATION_RE = /^(?:export\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;

interface Lexed {
  // The source with comments blanked to spaces; strings and regex literals kept, so indexes match the source.
  readonly code: string;
  readonly strings: readonly { readonly value: string; readonly index: number }[];
}

const REGEX_PRECEDERS = "(,=:[!&|?{};+-*%<>~^";

export function lex(src: string): Lexed {
  let code = "";
  let prev = "";
  const strings: { value: string; index: number }[] = [];
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i]!;
    const d = src[i + 1];
    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") {
        code += " ";
        i++;
      }
      continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      for (; i < stop; i++) code += src[i] === "\n" ? "\n" : " ";
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i++;
      let value = "";
      while (i < n && src[i] !== c && src[i] !== "\n") {
        if (src[i] === "\\") {
          value += src[i + 1] ?? "";
          i += 2;
        } else value += src[i++];
      }
      if (src[i] === c) i++;
      code += src.slice(start, i);
      strings.push({ value, index: start });
      prev = c;
      continue;
    }
    if (c === "`") {
      const start = i++;
      let value = "";
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") {
          value += src[i + 1] ?? "";
          i += 2;
        } else if (src[i] === "$" && src[i + 1] === "{") {
          let depth = 1;
          value += "${";
          i += 2;
          while (i < n && depth > 0) {
            if (src[i] === "{") depth++;
            else if (src[i] === "}") depth--;
            value += src[i++];
          }
        } else value += src[i++];
      }
      if (src[i] === "`") i++;
      code += src.slice(start, i);
      strings.push({ value, index: start });
      prev = "`";
      continue;
    }
    if (c === "/" && (prev === "" || REGEX_PRECEDERS.includes(prev))) {
      const start = i++;
      let inClass = false;
      while (i < n && src[i] !== "\n") {
        const ch = src[i]!;
        if (ch === "\\") i += 2;
        else if (ch === "[") {
          inClass = true;
          i++;
        } else if (ch === "]") {
          inClass = false;
          i++;
        } else if (ch === "/" && !inClass) break;
        else i++;
      }
      if (src[i] === "/") i++;
      while (i < n && /[a-z]/i.test(src[i]!)) i++;
      code += src.slice(start, i);
      prev = ")";
      continue;
    }
    code += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { code, strings };
}

async function listTsFiles(dir: string, extension = /\.ts$/): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listTsFiles(full, extension)));
    else if (entry.isFile() && extension.test(entry.name)) out.push(full);
  }
  return out;
}

// The package names of the extensions/* workspaces, read from their package.json.
async function extensionPackages(root: string): Promise<readonly string[]> {
  const names: string[] = [];
  for (const dir of await subdirs(join(root, "extensions"))) {
    try {
      const { name } = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: string };
      if (name !== undefined) names.push(name);
    } catch {
      // A directory without a package.json is not a workspace package.
    }
  }
  return names;
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}

type Area = "core" | "api" | "host" | "extension" | "other";

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function importViolation(file: string, pkgDir: string, spec: string, messengerDir: string): string | undefined {
  if (spec === "@pivot/core" || spec.startsWith("@pivot/core/")) return "imports @pivot/core";
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const rel = relative(pkgDir, resolve(dirname(file), spec));
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return "relative path leaves its package";
    return undefined;
  }
  if (spec === "fast-check" && relative(pkgDir, file).startsWith(`test${sep}`) && file.endsWith(".test.ts")) return undefined;
  // Intake preparation is shared by Sources; Durable's Pi Images processor only shrinks, so this helper also enlarges
  // tiny images. Keep the direct WASM dependency confined to that boundary and its regression test.
  if (pkgDir.endsWith(join("packages", "extension-api")) && spec === "@silvia-odwyer/photon/photon_rs.js" &&
    [join("src", "prepare-image.ts"), join("test", "prepare-image.test.ts")].includes(relative(pkgDir, file))) return undefined;
  // Keep RFC 8291 encryption and VAPID signing confined to the browser delivery adapter.
  if (pkgDir.endsWith(join("extensions", "notify")) && relative(pkgDir, file) === join("src", "push.ts") && spec === "web-push") return undefined;
  if (ALLOWED_BARE.some((re) => re.test(spec))) return undefined;
  if (pkgDir === messengerDir && MESSENGER_ONLY.some((re) => re.test(spec))) return undefined;
  return "bare package outside allowlist";
}

// True when an import specifier reaches into the core package by a subpath or a relative path (not through the public entry @pivot/core).
function intoCore(root: string, file: string, spec: string): boolean {
  if (spec.startsWith("@pivot/core/")) return true;
  if (!spec.startsWith(".") && !spec.startsWith("/")) return false;
  const rel = relative(join(root, "packages", "core"), resolve(dirname(file), spec));
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Test support that ships inside src: it is written like tests, so B4 and B6 leave it alone.
function isTestSupport(file: string): boolean {
  const parts = file.split(sep);
  return parts.includes("testing") || parts[parts.length - 1] === "testing.ts";
}

// B17's owners: each name a canonical module exports with that module, the names each module exports, and a name two
// canonical modules both export, which has no single owner and is reported at the second.
interface CanonicalOwners {
  readonly owner: Map<string, string>;
  readonly exported: Map<string, Set<string>>;
  readonly offenders: Offender[];
}
async function canonicalOwners(root: string, posix: (file: string) => string): Promise<CanonicalOwners> {
  const modules: string[] = [];
  for (const entry of CANONICAL_MODULES) {
    if (!entry.endsWith("/")) modules.push(entry);
    else for (const file of await listTsFiles(resolve(root, entry))) if (dirname(file) === resolve(root, entry) && !file.endsWith(`${sep}index.ts`)) modules.push(posix(file));
  }
  const owner = new Map<string, string>();
  const exported = new Map<string, Set<string>>();
  const offenders: Offender[] = [];
  for (const module of modules) {
    if (!existsSync(join(root, module))) continue;
    const { code } = lex(await readFile(join(root, module), "utf8"));
    const names = new Set<string>();
    exported.set(module, names);
    for (const m of code.matchAll(EXPORTED_DECLARATION_RE)) {
      const name = m[1] ?? "";
      names.add(name);
      const first = owner.get(name);
      if (first === undefined) owner.set(name, module);
      else if (first !== module) offenders.push({ file: module, line: lineOf(code, m.index ?? 0), rule: "B17", reason: `exports ${name}, which ${first} also exports; one canonical module owns a name` });
    }
  }
  return { owner, exported, offenders };
}

// B17: every top-level declaration, in any package's src, of a name a canonical module exports, outside the canonical
// modules that export it and the allowed copies; and every allowance that went stale.
async function canonicalCopies(root: string): Promise<Offender[]> {
  const posix = (file: string): string => relative(root, file).split(sep).join("/");
  const { owner, exported, offenders } = await canonicalOwners(root, posix);
  const used = new Set<CanonicalCopy>();
  for (const pkg of [...(await subdirs(join(root, "packages"))), ...(await subdirs(join(root, "extensions")))]) {
    for (const file of await listTsFiles(join(pkg, "src"))) {
      const path = posix(file);
      const { code } = lex(await readFile(file, "utf8"));
      for (const m of code.matchAll(TOP_LEVEL_DECLARATION_RE)) {
        const name = m[1] ?? "";
        const module = owner.get(name);
        if (module === undefined || exported.get(path)?.has(name)) continue;
        const copy = CANONICAL_COPIES.find((c) => c.file === path && c.name === name && c.owner === module);
        if (copy !== undefined) used.add(copy);
        else offenders.push({ file: path, line: lineOf(code, m.index ?? 0), rule: "B17", reason: `declares ${name}, which ${module} owns; import it from there` });
      }
    }
  }
  for (const copy of CANONICAL_COPIES) {
    if (!existsSync(join(root, copy.owner)) || !existsSync(join(root, copy.file))) continue;
    if (owner.get(copy.name) !== copy.owner) offenders.push({ file: copy.file, line: 1, rule: "B17", reason: `${copy.owner} no longer owns ${copy.name}; remove it from CANONICAL_COPIES` });
    else if (!used.has(copy)) offenders.push({ file: copy.file, line: 1, rule: "B17", reason: `no longer declares ${copy.name}; remove it from CANONICAL_COPIES` });
  }
  return offenders;
}

// B16: no runtime import cycle. A cycle of value imports makes load order decide which module sees an unset binding.
// A cycle that needs a type-only import vanishes at runtime but still ties its files into one unit to read and to
// change, so the ones that predate the rule are counted in scripts/check-deps.baseline.json and may only shrink
// (import-cycles.ts). Modules are joined across packages, through the relative specifier a source file writes and the
// @pivot/<pkg> entry its package.json names.
// Every entry a package exports: "@pivot/x" and each "@pivot/x/<subpath>" resolve to their own file, so a cycle
// through a subpath import is a cycle too.
async function packageEntries(packages: readonly string[]): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  for (const pkgDir of packages) {
    try {
      const manifest = JSON.parse(await readFile(join(pkgDir, "package.json"), "utf8")) as { name?: string; exports?: unknown };
      if (manifest.name === undefined) continue;
      const exported = typeof manifest.exports === "object" && manifest.exports !== null ? Object.entries(manifest.exports) : [];
      for (const [key, target] of exported) {
        if (typeof target !== "string") continue;
        entries.set(key === "." ? manifest.name : `${manifest.name}/${key.replace(/^\.\//, "")}`, join(pkgDir, target));
      }
      if (!entries.has(manifest.name)) entries.set(manifest.name, join(pkgDir, "src", "index.ts"));
    } catch {}
  }
  return entries;
}

async function importGraph(root: string): Promise<ImportGraph> {
  const packages = [...(await subdirs(join(root, "packages"))), ...(await subdirs(join(root, "extensions")))];
  const entries = await packageEntries(packages);
  const edges = new Map<string, Set<string>>();
  const all = new Map<string, Set<string>>();
  const sites = new Map<string, { file: string; line: number }>();
  const TYPE_ONLY = /^import\s+type\b/;
  const resolveSpec = (file: string, spec: string): string | undefined => {
    if (spec.startsWith(".")) {
      const base = resolve(dirname(file), spec);
      for (const candidate of [base, `${base.replace(/\.ts$/, "")}.ts`, join(base, "index.ts")]) {
        if (/\.tsx?$/.test(candidate) && !candidate.includes(`${sep}node_modules${sep}`) && existsSync(candidate)) return candidate;
      }
      return undefined;
    }
    return entries.get(spec);
  };
  for (const pkgDir of packages) {
    for (const file of await listTsFiles(join(pkgDir, "src"), /\.tsx?$/)) {
      const source = await readFile(file, "utf8");
      const { code } = lex(source);
      const targets = edges.get(file) ?? new Set<string>();
      edges.set(file, targets);
      const everything = all.get(file) ?? new Set<string>();
      all.set(file, everything);
      for (const m of code.matchAll(SPEC_RE)) {
        const start = m.index ?? 0;
        const lineStart = code.lastIndexOf("\n", start) + 1;
        const lineEnd = code.indexOf("\n", start);
        const statement = code.slice(lineStart, lineEnd < 0 ? code.length : lineEnd);
        const target = resolveSpec(file, m[1] ?? "");
        if (target === undefined || target === file) continue;
        everything.add(target);
        const key = `${file}\u0000${target}`;
        if (!sites.has(key)) sites.set(key, { file, line: lineOf(code, start) });
        if (!TYPE_ONLY.test(statement.trim())) targets.add(target);
      }
    }
  }
  return { edges, all, sites };
}

// B18: every import across the page's layers that goes the wrong way, and every network primitive a shell names. A
// module's layer is the first directory below src/, or "boot" for the files beside them (main.tsx, app.tsx, ...).
async function consoleLayers(root: string, seen: Set<string>): Promise<Offender[]> {
  const base = join(root, CONSOLE_SRC);
  const offenders: Offender[] = [];
  for (const entry of existsSync(base) ? await readdir(base, { recursive: true, withFileTypes: true }) : []) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    const file = join(entry.parentPath, entry.name);
    const path = relative(base, file).split(sep);
    const layer = path.length > 1 ? path[0]! : "boot";
    seen.add(file);
    const { code } = lex(await readFile(file, "utf8"));
    const at = (index: number, reason: string, spec?: string): void =>
      void offenders.push({ file: relative(root, file), line: lineOf(code, index), rule: "B18", reason, ...(spec !== undefined ? { spec } : {}) });
    for (const m of code.matchAll(SPEC_RE)) {
      const spec = m[1] ?? "";
      const target = spec.startsWith(".") ? relative(base, resolve(dirname(file), spec)).split(sep)[0] : "package";
      if (target === "shells" && layer !== "shells" && layer !== "boot") at(m.index ?? 0, `a ${layer === "parts" ? "part" : `${layer} module`} imports a shell; a part never knows which shell it is in`, spec);
      if (layer === "state" && target !== "state") at(m.index ?? 0, "the state layer imports only the state layer: it has no DOM", spec);
      if (layer === "lib" && target !== "lib" && target !== "state" && target !== "package") at(m.index ?? 0, "lib/ imports only state/ and itself: parts and shells sit over it", spec);
      if ((layer === "parts" || layer === "shells") && !CONSOLE_LAYERS.has(target ?? "") && target !== "package") at(m.index ?? 0, `a ${layer === "parts" ? "part" : "shell"} imports a file beside src/; those boot the page and sit over the layers`, spec);
    }
    if (layer === "shells") for (const m of code.matchAll(CONSOLE_NETWORK_RE)) at(m.index ?? 0, `a shell reaches the server itself ("${m[0].trim()}"); it goes through the actions`);
  }
  return offenders;
}

// B10, beyond the host: code outside the packages' own sources (the e2e package, verification/, scripts/, .agents/)
// reaches a package only through its public entries (@pivot/core, @pivot/core/testing, @pivot/host, ...), never by a
// path into another package's src/ or test/. Only a literal specifier right after from/import/require counts, so a
// fixture's text that spells an import does not.
const OUTSIDE_DIRS = [join("packages", "e2e"), "verification", "scripts", ".agents"];
const IMPORT_BEFORE_RE = /\b(?:from|import|require)\s*\(?\s*$/;
const PACKAGE_INTERNAL_RE = /^(?:packages|extensions)\/[^/]+\/(?:src|test)\//;

async function outsideImports(root: string, seen: Set<string>): Promise<Offender[]> {
  const offenders: Offender[] = [];
  for (const dir of OUTSIDE_DIRS) {
    for (const file of await listTsFiles(join(root, dir))) {
      seen.add(file);
      const { code, strings } = lex(await readFile(file, "utf8"));
      const own = relative(root, file).split(sep).slice(0, 2).join("/");
      for (const s of strings) {
        if (!IMPORT_BEFORE_RE.test(code.slice(Math.max(0, s.index - 40), s.index))) continue;
        const target = s.value.startsWith(".") ? relative(root, resolve(dirname(file), s.value)).split(sep).join("/") : s.value;
        const reached = s.value.startsWith(".") ? PACKAGE_INTERNAL_RE.test(target) && !target.startsWith(`${own}/`) : /^@pivot\/[^/]+\/(?:src|test)\//.test(s.value);
        if (reached) offenders.push({ file: relative(root, file), line: lineOf(code, s.index), rule: "B10", reason: "imports another package's src/ or test/; use its public entry (@pivot/core, @pivot/core/testing, @pivot/host)", spec: s.value });
      }
    }
  }
  return offenders;
}

export async function checkTree(root: string): Promise<CheckResult> {
  const offenders: Offender[] = [];
  const seen = new Set<string>();
  const messengerDir = join(root, "extensions", "messenger");
  const extensions = await extensionPackages(root);
  const add = (file: string, text: string, index: number, rule: Rule, reason: string, spec?: string): void =>
    void offenders.push({ file: relative(root, file), line: lineOf(text, index), rule, reason, ...(spec !== undefined ? { spec } : {}) });

  // B3: extension packages and the extension API import only their allowed packages.
  const importDirs = [...(await subdirs(join(root, "extensions"))), join(root, "packages", "extension-api")];
  for (const pkgDir of importDirs) {
    for (const file of await listTsFiles(pkgDir)) {
      seen.add(file);
      const { code } = lex(await readFile(file, "utf8"));
      for (const m of code.matchAll(SPEC_RE)) {
        const spec = m[1] ?? "";
        const reason = importViolation(file, pkgDir, spec, messengerDir);
        if (reason) add(file, code, m.index ?? 0, "B3", reason, spec);
      }
    }
  }

  // B12: supervisor modules import only node:* or each other, never a config, settings or core module
  // that would let judgment creep in.
  for (const pkgDir of await subdirs(join(root, "packages"))) {
    for (const file of await listTsFiles(join(pkgDir, "src"))) {
      const source = join(pkgDir, "src");
      if (!SUPERVISOR_FILES.has(relative(source, file).split(sep).join("/"))) continue;
      seen.add(file);
      const { code } = lex(await readFile(file, "utf8"));
      for (const m of code.matchAll(SPEC_RE)) {
        const spec = m[1] ?? "";
        if (spec.startsWith("node:")) continue;
        if (spec.startsWith(".") && SUPERVISOR_FILES.has(relative(source, resolve(dirname(file), spec)).split(sep).join("/"))) continue;
        add(file, code, m.index ?? 0, "B12", "the supervisor imports only node:* and its own files", spec);
      }
    }
  }

  const srcDirs: { dir: string; area: Area }[] = [];
  for (const pkg of await subdirs(join(root, "packages"))) {
    const name = pkg.split(sep).pop();
    const area: Area = name === "core" ? "core" : name === "extension-api" ? "api" : name === "host" ? "host" : "other";
    srcDirs.push({ dir: join(pkg, "src"), area });
  }
  for (const pkg of await subdirs(join(root, "extensions"))) srcDirs.push({ dir: join(pkg, "src"), area: "extension" });

  for (const { dir, area } of srcDirs) {
    for (const file of await listTsFiles(dir)) {
      seen.add(file);
      const { code, strings } = lex(await readFile(file, "utf8"));
      const support = isTestSupport(file);
      if (area === "core" || area === "api") {
        for (const s of strings) {
          if (extensions.some((pkg) => s.value.includes(pkg)) || EXTENSION_PACKAGE_RE.test(s.value)) add(file, code, s.index, "B1", "names an extension package", s.value);
        }
      }
      if (area === "host") {
        for (const m of code.matchAll(SPEC_RE)) {
          const spec = m[1] ?? "";
          const imported = extensions.find((pkg) => spec === pkg || spec.startsWith(`${pkg}/`)) ?? (EXTENSION_PACKAGE_RE.test(spec) ? spec : undefined);
          const allowed = HOST_EXTENSION_IMPORTS.some((exception) => exception.file === relative(root, file) && exception.pkg === imported);
          if (imported !== undefined && !allowed) add(file, code, m.index ?? 0, "B2", "imports an extension package by name", spec);
          // B3': only the one storage module may open pivot.sqlite.
          if (SQLITE_SPEC_RE.test(spec) && relative(root, file) !== SQLITE_ALLOWED) {
            add(file, code, m.index ?? 0, "B3'", "opens pivot.sqlite outside the one storage module (packages/host/src/storage.ts)", spec);
          }
        }
        for (const pattern of [CREDENTIAL_KEY_LITERAL_RE, PROVIDER_ID_LITERAL_RE]) {
          const hit = pattern.exec(code);
          if (hit) add(file, code, hit.index, "B7", "a literal auth.json key or provider id; ids come only from config.json");
        }
      }
      // B11: the literal "operator" as a source id, outside the core's one-time rewrite of a pre-03 row.
      if (relative(root, file) !== OPERATOR_LITERAL_ALLOWED) {
        for (const s of strings) {
          if (s.value === "operator") add(file, code, s.index, "B11", 'the literal "operator" as a source id lives only in packages/core/src/migrate-identity.ts');
        }
      }
      // B14: the /webhooks/ prefix is spelled in one file.
      if (relative(root, file) !== WEBHOOK_PREFIX_ALLOWED) {
        for (const s of strings) {
          if (s.value === "/webhooks/") add(file, code, s.index, "B14", "the /webhooks/ prefix is spelled only in packages/host/src/server/webhooks.ts");
        }
      }
      // B13: a period tool's name is reserved to the core's own bundles; no extension package may define one.
      if (area === "extension") {
        for (const m of code.matchAll(DEFINE_TOOL_NAME_ALL_RE)) {
          const name = m[1] ?? "";
          if (PERIOD_TOOL_NAMES.has(name)) add(file, code, m.index ?? 0, "B13", `defines "${name}", a period tool reserved to the core`);
        }
      }
      if (area !== "core") {
        for (const m of code.matchAll(SPEC_RE)) {
          const spec = m[1] ?? "";
          if (!intoCore(root, file, spec)) continue;
          if (area === "host") add(file, code, m.index ?? 0, "B10", "imports a core internal; the host uses only the public entry @pivot/core", spec);
          if (!support && CORE_DOCS_MODULE_RE.test(spec)) add(file, code, m.index ?? 0, "B9", "imports the core's document module", spec);
        }
        if (!support) {
          for (const m of code.matchAll(PIVOT_STATE_WRITE_RE)) add(file, code, m.index ?? 0, "B9", `"${m[0]}" outside packages/core/src; Pivot state is written only by the core`);
        }
      }
      if (!support) {
        const digits = SNOWFLAKE_RE.exec(code);
        if (digits) add(file, code, digits.index, "B4", "a 17-20 digit literal (a platform id)");
        const instance = INSTANCE_LITERAL_RE.exec(code);
        if (instance) add(file, code, instance.index, "B6", "instance set to a string literal; it comes from the settings file");
      }
      if (area === "core" || area === "api" || area === "host") {
        const word = PLATFORM_WORD_RE.exec(code);
        if (word) add(file, code, word.index, "B5", `platform word "${word[0]}" outside the messenger extension`);
      }
    }
  }
  offenders.push(...(await canonicalCopies(root)), ...(await consoleLayers(root, seen)), ...(await outsideImports(root, seen)));
  // B16: an import cycle, runtime or past the baseline.
  offenders.push(...(await cycleOffenders(root, await importGraph(root))).map((o) => ({ ...o, rule: "B16" as const })));
  return { offenders, scanned: seen.size };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.includes("--update")) {
    await lowerCycleBaseline(repoRoot, await importGraph(repoRoot));
  }
  const { offenders, scanned } = await checkTree(repoRoot);
  if (offenders.length > 0) {
    for (const o of offenders) console.error(`${o.file}:${o.line}: [${o.rule}] ${o.reason}${o.spec !== undefined ? `: "${o.spec}"` : ""}`);
    console.error(`check:deps failed: ${offenders.length} offence(s) in ${scanned} scanned files`);
    process.exitCode = 1;
  } else {
    console.log(`check:deps ok: ${scanned} files scanned`);
  }
}
