// A throwaway git repository for the release gates' tests: real commits and real tags, so a test exercises the same git
// reads the gate does (`git show <tag>:CHANGELOG.md`) instead of a mocked stand-in.
//
// Not a `.test.ts` file: `scripts/test-unit.ts` runs every `scripts/*.test.ts`, and this is the helper they share.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface Fixture {
  readonly root: string;
  /** Write files (path -> text) and commit them with `message`. Returns the commit sha. */
  readonly commit: (message: string, files: Readonly<Record<string, string>>) => string;
  /** A lightweight tag, which is what a Pivot release is. */
  readonly tag: (name: string) => void;
  readonly git: (args: readonly string[]) => string;
  readonly remove: () => void;
}

const ENV = {
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_DATE: "2026-11-30T00:00:00+09:00",
  GIT_COMMITTER_DATE: "2026-11-30T00:00:00+09:00",
};

/**
 * The environment a fixture's git runs in. A git hook exports `GIT_DIR`, `GIT_INDEX_FILE` and friends, and git honours
 * them over `-C <dir>`: run from the pre-commit hook, a fixture would otherwise commit and tag into the repository
 * being committed to. Every `GIT_*` variable is dropped, then the fixed identity and dates are set.
 */
export function isolatedGitEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
  return { ...env, ...extra };
}

/** An empty repository on `main`; `commit` gives a tag something to point at. */
export function fixtureRepo(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "pivot-release-"));
  const git = (args: readonly string[]): string =>
    execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: isolatedGitEnv(ENV) }).trim();
  git(["init", "--quiet", "--initial-branch", "main"]);
  const commit = (message: string, files: Readonly<Record<string, string>>): string => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    git(["add", "--all"]);
    git(["commit", "--quiet", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };
  const tag = (name: string): void => void git(["tag", name]);
  return { root, commit, tag, git, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** The root `package.json` a fixture releases carry. */
export function rootManifest(version: string): string {
  return `${JSON.stringify({ name: "pivot", version, private: true, workspaces: ["packages/*"] }, null, 2)}\n`;
}

/** A workspace manifest with a `@pivot/*` pin, which is the pair a release raises together. */
export function workspaceManifest(name: string, version: string, pins: Record<string, string> = {}): string {
  return `${JSON.stringify({ name, version, private: true, dependencies: pins }, null, 2)}\n`;
}

/** A CHANGELOG.md in the one heading form, newest first. */
export function changelog(sections: readonly { readonly heading: string; readonly body: string }[]): string {
  return ["# Changelog", "", ...sections.flatMap((section) => [section.heading, "", section.body.trim(), ""])].join("\n");
}
