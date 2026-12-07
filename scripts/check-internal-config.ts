// Check repository text for machine-specific configuration without printing the matched values.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Finding {
  readonly path: string;
  readonly line: number;
  readonly kind: string;
}

interface Rule {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly valid?: (value: string) => boolean;
}

const RULES: readonly Rule[] = [
  { kind: "absolute home path", pattern: /(?<![\w./}$-])(?:\/(?:Users|home)\/[\p{L}\p{N}_.-]+|\/root\/[\w.-]+|[a-z]:[\\/]Users[\\/]+[\p{L}\p{N}_.-]+|\/(?:private\/)?var\/folders\/\w{2}\/\w+)/giu },
  { kind: "private checkout", pattern: /(?<![\w-])pivot-(?:prod)\b|(?:~|\$\{?HOME\}?)[/\\](?:[\w.-]+[/\\])*pivot-dev\b/gi },
  { kind: "private extension path", pattern: /\.pi[/\\]agent[/\\]extensions\b/gi },
  { kind: "LaunchAgent label", pattern: /(?<![\w.])ai\.pivot\.(?:dev|bot)(?![\w-])/gi },
  {
    kind: "tailnet address",
    pattern: /(?<![\w.])100\.(?:6[4-9]|[789]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?!\w|\.\d)/g,
    valid: (value) => isIP(value) === 4,
  },
  { kind: "tailnet address", pattern: /(?<![\w:])fd7a:115c:a1e0:[\da-f:]+/gi, valid: (value) => isIP(value) === 6 },
  { kind: "private hostname", pattern: /(?<![\w.-])(?:[a-z0-9-]+\.)+(?:ts\.net|local|lan|internal)(?![\w.-])/gi },
  { kind: "platform ID", pattern: /(?<![\p{L}\d])\d{17,20}(?![\p{L}\d])/gu },
  { kind: "verification run ID", pattern: /\b20\d{6}-\d{6}\b/g },
  // One skill inside a person's own agent folder is their setup; the folder alone is a product default.
  { kind: "personal skill path", pattern: /(?<![\w./-])(?:~|\$\{?HOME\}?)[/\\]\.(?:agents|claude|codex|cursor)[/\\]skills[/\\][\p{L}\p{N}_.-]+/giu },
];

// Exceptions are exact values at exact paths, never an exemption for everything in a test or docs directory.
const DEFAULT_LABEL = "ai.pivot.bot";
const LABEL_PATHS = new Set([
  ".agents/skills/verify-environments/scripts/deploy-sandbox.sh",
  ".agents/skills/verify-environments/scripts/doctor.sh",
  "docs/environments.md",
  `packages/host/launchd/${DEFAULT_LABEL}.plist.in`,
  "packages/host/src/launchd-cli.ts",
  "packages/host/src/paths.ts",
  "scripts/check-internal-config.ts",
  "packages/host/test/launchd.test.ts",
  "scripts/deploy.sh",
  "scripts/pivot.mjs",
  "scripts/pivot.test.ts",
]);
const SAMPLES: Readonly<Record<string, readonly string[]>> = {
  "extensions/coding-tools/test/bash.test.ts": ["/Users/me"],
  "extensions/messenger/test/references.test.ts": ["123456789012345678", "223456789012345678"],
  "packages/core/test/migrate-identity.test.ts": ["123456789012345678", "223456789012345678"],
  "packages/host/test/launchd.test.ts": ["/Users/tester"],
  "packages/host/test/prompts.test.ts": ["/home/bot", "/home/agent"],
  "packages/host/test/server-admit.test.ts": ["100.64.0.2", "box.tail.ts.net", "other.tail.ts.net"],
  "packages/host/test/server-http.test.ts": ["100.64.0.2", "100.64.0.5", "box.tail.ts.net", "fox.tailnet-abc.ts.net", "other.ts.net"],
  "packages/host/test/server-request.test.ts": ["box.tail.ts.net"],
  "packages/host/test/supervisor-tailnet.test.ts": ["fox.tailnet-abc.ts.net"],
  "scripts/check-internal-config.test.ts": ["/Users/fixture", "/home/fixture", String.raw`C:\Users\fixture`, "ai.pivot.bot", "100.127.255.254", "fd7a:115c:a1e0::1234", "fixture.tailnet.ts.net", "fixture.local", "12345678901234567", "123456789012345678", "12345678901234567890", "20990101-000000", "host.docker.internal", "/home/travis"],
  "packages/host/test/tailnet.test.ts": ["fox.tailnet-abc.ts.net", "other.ts.net"],
  "scripts/check-deps.test.ts": ["12345678901234567", "12345678901234567890"],
};
// Public names that look internal: Docker's documented name for the host, and directories a benchmark dataset's own
// container images use (quoted in research notes and kept as an item's working directory in the bench's item lists).
const DOCKER_HOST = "host.docker.internal";
const DATASET_HOME_DIRS = ["/home/github", "/home/travis"];
const PUBLIC_NAMES: Readonly<Record<string, readonly string[]>> = {
  ".agents/skills/verify-bench/SKILL.md": [DOCKER_HOST],
  "bench/README.md": [DOCKER_HOST],
  "bench/bundle/make_bundle.py": [DOCKER_HOST],
  "bench/harbor/run-in-main.sh": [DOCKER_HOST],
  "bench/ultimate/run-in-main.sh": [DOCKER_HOST],
  "bench/tools/leak-scan.py": [DOCKER_HOST],
  ...Object.fromEntries(
    ["candidates.json", "queue_full.json", "queue_regate.json", ...["results", "results_before_fix"].flatMap((dir) => ["agentops", "google-auto"].map((name) => `${dir}/sb-fix-build-${name}.json`))].map((file) => [`bench/gate/${file}`, DATASET_HOME_DIRS]),
  ),
  ".re0/research/benchmarks/situations-stall-scope-attention.md": ["/home/user"],
  "doc/ulw-research/benchmark-conversion/wave-1-shell-worlds.md": ["/root/scan_data.stl", "/root/mass_report.json"],
};
const ARTICLE_PATHS = new Set(["scripts/check-internal-config.ts"]);
// This public source uses a snowflake just like Discord, including in its translation mirror.
const PUBLIC_ARTICLES = ["https://x.com/DeepSeekHarness/status/2116857257245987236", "api.fxtwitter.com/DeepSeekHarness/status/2116857257245987236"];

function allowed(path: string, value: string, line: string, offset: number): boolean {
  if (value === DEFAULT_LABEL && LABEL_PATHS.has(path)) return true;
  if (SAMPLES[path]?.includes(value) || PUBLIC_NAMES[path]?.includes(value)) return true;
  if (path === "scripts/check-internal-config.ts" && [...Object.values(SAMPLES), ...Object.values(PUBLIC_NAMES)].some((values) => values.includes(value))) return true;
  return ARTICLE_PATHS.has(path) && PUBLIC_ARTICLES.some((url) => {
    return url.endsWith(`/${value}`) && line.startsWith(url, offset - url.length + value.length);
  });
}

/**
 * The person's private words (names of their own tools, projects and organisations), read from a file outside the
 * repository so the words themselves are never committed: `$PIVOT_PRIVATE_WORDS`, else
 * `$XDG_CONFIG_HOME/pivot/private-words.txt` (`~/.config` by default). One word per line, `#` starts a comment. An
 * absent file gives no words, so a clone without one checks what it always did.
 */
export function privateWords(env: NodeJS.ProcessEnv = process.env): { file: string; words: string[] } {
  const file = env.PIVOT_PRIVATE_WORDS || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pivot", "private-words.txt");
  if (!existsSync(file)) return { file, words: [] };
  const words = readFileSync(file, "utf8").split("\n").map((line) => line.replace(/#.*/, "").trim().toLowerCase()).filter(Boolean);
  return { file, words: [...new Set(words)] };
}

function wordRule(word: string): Rule {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { kind: "private word", pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu") };
}

/** Diagnose a file's text without exposing the offending content; `words` adds the person's private words. */
export function scan(path: string, text: string, words: readonly string[] = []): Finding[] {
  const rules = words.length === 0 ? RULES : [...RULES, ...words.map(wordRule)];
  return text.split("\n").flatMap((line, index) => rules.flatMap(({ kind, pattern, valid }) => {
    for (const match of line.matchAll(pattern)) {
      if ((!valid || valid(match[0])) && !allowed(path, match[0], line, match.index)) return [{ path, line: index + 1, kind }];
    }
    return [];
  }));
}

function report(findings: readonly Finding[]): void {
  for (const { path, line, kind } of findings) console.log(`${path}:${line}: ${kind}`);
}

function checkTree(dir: string): void {
  const root = realpathSync(dir);
  const output = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
  });
  let scanned = 0;
  let count = 0;
  const files = [...new Set(output.split("\0").filter(Boolean))].sort();
  const { words } = privateWords();
  for (const [index, path] of files.entries()) {
    if (scan(path, path, words).length > 0) {
      // The path itself might contain the value, so don't echo it.
      console.log(`Git file #${index + 1}: internal configuration in its name (inspect the sorted Git file list locally)`);
      count++;
      continue;
    }
    const file = join(root, path);
    if (!existsSync(file) || !lstatSync(file).isFile() || realpathSync(file) !== file) continue;
    const text = asText(readFileSync(file));
    if (text === undefined) continue;
    scanned++;
    const findings = scan(path, text, words);
    report(findings);
    count += findings.length;
  }
  const list = words.length === 0 ? "no private word list" : `${words.length} private words`;
  console.log(`internal config ${count === 0 ? "ok" : `FAILED (${count})`}: ${scanned} text files scanned, ${list}`);
  if (count > 0) {
    console.log("Use placeholders or operator-supplied configuration; keep machine-specific runbooks and evidence outside the repository. Use synthetic values in fixtures.");
    process.exitCode = 1;
  }
}

function asText(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return;
  const text = bytes.toString("utf8");
  return Buffer.from(text).equals(bytes) ? text : undefined;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkTree(process.argv[2] ?? fileURLToPath(new URL("../", import.meta.url)));
}
