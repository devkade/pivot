// The git reads the release gates share, and the two shapes a release is written in.
//
// Every read goes through `git -C <root>`, never through the working tree's index: this repository's dev checkout is a
// bare repository with a worktree, where `git status` and `git describe` fail with "this operation must be run in a
// work tree" (see `.agents/skills/release-tag/SKILL.md`). `show`, `for-each-ref` and `rev-parse` work there, and they
// are all a gate needs: a tag's CHANGELOG.md and a tag's package.json are read from the tag, so a local edit cannot
// make a released section pass.
import { execFileSync } from "node:child_process";
import { compareVersions } from "./changelog.ts";

export interface Git {
  readonly root: string;
}

// A git hook exports the repository it runs for (`GIT_DIR`, `GIT_INDEX_FILE`, `GIT_WORK_TREE`), and git prefers them to
// `-C <root>`. A gate asked about `root` reads `root`, so those three are dropped from every read.
const REPOSITORY_VARIABLES = new Set(["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]);
const readEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([key]) => !REPOSITORY_VARIABLES.has(key)));

export function git(root: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    env: readEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    // A read whose answer is "the tag does not carry that file" must not print git's own complaint onto a gate's output.
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

/** `git` output, or undefined when it exits non-zero: used for reads whose absence is an answer (a file not in a tag). */
export function tryGit(root: string, args: readonly string[]): string | undefined {
  try {
    return git(root, args);
  } catch {
    return undefined;
  }
}

const RELEASE_TAG = /^v(\d+\.\d+\.\d+)$/;

/** A release tag is `vX.Y.Z`; the working tags this repository also carries (`adr-archive`, `roles-r-…`) are not one. */
export function versionOfTag(tag: string): string | undefined {
  return RELEASE_TAG.exec(tag)?.[1];
}

/** Every release tag, newest version first. Version order, not creation order: a patch cut later still sorts last. */
export function releaseTags(root: string): readonly string[] {
  const listed = tryGit(root, ["for-each-ref", "--format=%(refname:short)", "refs/tags"]) ?? "";
  return listed
    .split("\n")
    .filter((tag) => versionOfTag(tag) !== undefined)
    .sort((left, right) => compareVersions(versionOfTag(right)!, versionOfTag(left)!));
}

/** A file as the tag holds it, or undefined when the tag does not carry that path at all. */
export function fileAt(root: string, tag: string, path: string): string | undefined {
  return tryGit(root, ["show", `${tag}:${path}`]);
}

/** The tag's own CHANGELOG.md. `v0.1.0` has none: the changelog started with the commit that became `v0.2.0`. */
export function changelogAt(root: string, tag: string): string | undefined {
  return fileAt(root, tag, "CHANGELOG.md");
}

/** The version the root `package.json` carries at a tag: what a deploy's checkout will say it is running. */
export function versionAt(root: string, tag: string): string | undefined {
  const manifest = fileAt(root, tag, "package.json");
  if (manifest === undefined) return undefined;
  try {
    return (JSON.parse(manifest) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

export interface Manifest {
  readonly path: string;
  readonly name?: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

/** Every `package.json` a release raises: the root and each workspace, read from the tag. */
export function manifestsAt(root: string, tag: string): readonly Manifest[] {
  const listed = tryGit(root, ["ls-tree", "-r", "--name-only", tag]) ?? "";
  const paths = listed
    .split("\n")
    .filter((path) => path === "package.json" || /^(?:packages|extensions)\/[^/]+\/package\.json$/.test(path))
    .sort();
  const manifests: Manifest[] = [];
  for (const path of paths) {
    const text = fileAt(root, tag, path);
    if (text === undefined) continue;
    try {
      manifests.push({ path, ...(JSON.parse(text) as Omit<Manifest, "path">) });
    } catch {
      manifests.push({ path });
    }
  }
  return manifests;
}
