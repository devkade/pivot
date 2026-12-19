// Verify pinned checkout candidates and share immutable Console builds across host generations.
import type { Dirent } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { digest, discardPage, matchesPage, PAGE_FILES, pageHashes, publishPage, SHARED_WEB_MANIFEST, stagePage, viteBin, webInputs } from "../console-page.ts";
import { directory, owned, regular, withLease } from "./journal.ts";
import { gitIn, tracksChannel, type Git, type UpdateChannel } from "../panels/update-check.ts";
import { installOwedNow } from "./plan.ts";

/** The API has no negotiated version yet. Pin its exact contract until a wider range is declared. */
export async function pageKey(repo: string): Promise<string> {
  const paths: string[] = [];
  async function include(path: string, entry?: Dirent): Promise<void> {
    const file = join(repo, path);
    const info = entry ?? await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!info) return;
    if (info.isFile()) paths.push(path);
    else if (info.isDirectory()) {
      const entries = await readdir(file, { withFileTypes: true });
      for (const child of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        const name = child.name;
        if (name === "node_modules" || name.startsWith(".dist-next-") || (path === "packages/console" && name === "dist")) continue;
        await include(`${path}/${name}`, child);
      }
    } else throw new Error(`invalid console input ${path}`);
  }
  for (const path of ["packages/console", ...await webInputs(repo), SHARED_WEB_MANIFEST, "packages/host/src/server", "packages/extension-api/src", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json", "tsconfig.base.json", ".npmrc"]) await include(path);
  // Bound open files and keep the original traversal order in the proof.
  const inputs: [string, string][] = [];
  for (let i = 0; i < paths.length; i += 16) {
    const batch = paths.slice(i, i + 16);
    inputs.push(...await Promise.all(batch.map(async (path): Promise<[string, string]> => [path, digest(await readFile(join(repo, path)))])));
  }
  const env = Object.keys(process.env).filter((name) => /^(VITE_|NODE_ENV$|NODE_OPTIONS$|PIVOT_URL$|BROWSERSLIST|SOURCE_DATE_EPOCH$|TZ$|LANG$)/.test(name)).sort().map((name) => [name, process.env[name]]);
  const vite = await readFile(join(dirname(viteBin(repo)), "../package.json"));
  return digest(JSON.stringify({ inputs, env, node: process.version, platform: process.platform, arch: process.arch, vite: digest(vite), files: PAGE_FILES }));
}

/** An approved range and its proof. Paths are always derived from the instance root. */
export interface Candidate {
  readonly restart?: boolean;
  readonly requestId?: string;
  readonly id: string;
  readonly base: string;
  readonly target: string;
  readonly channel: UpdateChannel;
  readonly page?: PageProof;
  readonly install: "unchanged" | "isolated" | "manual";
}

/** Revalidate both endpoints and the clean tracking branch under the clone lease. */
export async function checkRange(git: Git, range: Pick<Candidate, "channel" | "base" | "target">): Promise<void> {
  const { channel, base, target } = range;
  if ((await git("rev-parse", "--verify", `refs/remotes/origin/${channel}`)).trim() !== target) throw new Error("원격 대상이 바뀌었습니다. 업데이트를 다시 확인하세요");
  if ((await git("rev-parse", "HEAD")).trim() !== base || (await git("symbolic-ref", "--short", "-q", "HEAD")).trim() !== channel || !(await tracksChannel(git, channel))) throw new Error("checkout이 바뀌었습니다. 업데이트를 다시 확인하세요");
  if ((await git("status", "--porcelain", "--untracked-files=normal")).trim()) throw new Error("커밋하지 않은 변경이 있어 업데이트할 수 없습니다");
  await git("merge-base", "--is-ancestor", base, target);
}

/** Confirm the candidate still has the pinned tree, installed lock and verified page. */
export async function checkCandidate(root: string, job: Candidate): Promise<string> {
  const repo = await directory(join(await owned(root, job.id), "repo"));
  const git = gitIn(repo);
  if ((await git("rev-parse", "HEAD")).trim() !== job.target || (await git("status", "--porcelain")).trim()) throw new Error("candidate checkout changed");
  if (job.install !== "unchanged" && await installOwedNow(repo)) throw new Error("candidate install incomplete");
  if (job.page) await checkPage(root, repo, job.target, job.page);
  return repo;
}

/** Bind the record to the digest handed over by the approving host. */
export async function loadCandidate(root: string, id: string, hash: string): Promise<Candidate> {
  const text = await regular(join(await owned(root, id), "candidate.json"));
  if (digest(text) !== hash) throw new Error("candidate proof changed");
  const candidate: Candidate = JSON.parse(text);
  if (candidate.id !== id || candidate.install === "manual") throw new Error("invalid update candidate");
  return candidate;
}

/** Keep the approved commit separate from the reusable input key. */
export interface PageProof {
  readonly key: string;
  readonly target: string;
  readonly hashes: Record<string, string>;
  readonly checks: { readonly complete: true; readonly nonempty: true; readonly inputsStable: true };
}

async function verify(root: string, proof: PageProof): Promise<string> {
  await directory(root);
  if (!/^[a-f0-9]{64}$/.test(proof.key)) throw new Error("invalid page key");
  const entry = await directory(join(root, proof.key));
  const page = join(entry, "page");
  const actual = await pageHashes(page);
  if (JSON.stringify(actual) !== JSON.stringify(proof.hashes)) throw new Error("console page hash mismatch");
  return page;
}

const PAGE_LIMIT = 4;

async function approvedPage(root: string): Promise<string | undefined> {
  try {
    const id = await regular(join(root, "owner"));
    const candidate: Candidate = JSON.parse(await regular(join(await owned(root, id), "candidate.json")));
    return candidate.page?.key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/** Keep the current page and three recent builds, plus any approved handover. */
export async function verifiedPage(root: string, repo: string, target: string, build = stagePage): Promise<PageProof> {
  const proof = await cachePage(root, repo, target, build);
  // Only the supervisor evicts. Its publications are serialized, and the checkout lease
  // excludes a child between selecting a page and recording its approved candidate.
  try {
    const pages = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name) && entry.name !== proof.key);
    if (pages.length >= PAGE_LIMIT) await withLease(gitIn(repo), Date.now, async (check) => {
      const pinned = await approvedPage(root);
      const entries = await Promise.all(pages.filter(({ name }) => name !== pinned).map(async ({ name }) => {
        const path = join(root, name);
        return { path, time: (await lstat(path)).mtimeMs };
      }));
      for (const { path } of entries.sort((a, b) => b.time - a.time).slice(PAGE_LIMIT - 1)) {
        await check();
        await rm(path, { recursive: true, force: true });
      }
    });
  } catch (error) {
    console.warn(`Console cache cleanup deferred: ${String(error)}`);
  }
  return proof;
}

/** Prepare an immutable page without evicting a supervisor's in-flight build. */
export async function cachePage(root: string, repo: string, target: string, build = stagePage): Promise<PageProof> {
  await directory(root);
  const key = await pageKey(repo);
  const entry = join(root, key);
  const checks = { complete: true, nonempty: true, inputsStable: true } as const;
  const existing = await lstat(entry).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    await directory(entry);
    try {
      const stored: PageProof = JSON.parse(await regular(join(entry, "proof.json")));
      const proof = { key, target, hashes: stored.hashes, checks };
      if (stored.key !== key || JSON.stringify(stored.checks) !== JSON.stringify(checks)) throw new Error("invalid page proof");
      await verify(root, proof);
      return proof;
    } catch (error) {
      // Reject this attempt. A later retry can build a fresh copy without touching live files.
      await rm(entry, { recursive: true, force: true });
      throw error;
    }
  }
  const built = await build(repo);
  if (!built.ok || !built.dir) throw new Error(`콘솔 빌드 실패\n${built.output}`);
  if (dirname(built.dir) !== join(repo, "packages/console") || !/^\.dist-next-[a-zA-Z0-9]+$/.test(basename(built.dir))) throw new Error("unapproved staging directory");
  const temp = await mkdtemp(join(root, ".page-"));
  try {
    const hashes = await pageHashes(built.dir);
    if (key !== await pageKey(repo)) throw new Error("console inputs changed during build");
    const proof = { key, target, hashes, checks };
    const page = join(temp, "page");
    await mkdir(page);
    for (const name of PAGE_FILES) await copyFile(join(built.dir, name), join(page, name));
    await writeFile(join(temp, "proof.json"), JSON.stringify(proof));
    if (JSON.stringify(await pageHashes(page)) !== JSON.stringify(hashes)) throw new Error("console page changed during staging");
    await rename(temp, entry);
    return proof;
  } finally {
    await discardPage(built.dir);
    await rm(temp, { recursive: true, force: true });
  }
}

/** Reject drift in the target, build inputs or output files. */
export async function checkPage(root: string, repo: string, target: string, proof: PageProof): Promise<string> {
  if (proof.target !== target || proof.key !== await pageKey(repo)) throw new Error("console page provenance changed");
  return verify(root, proof);
}

/** Publish a disposable copy after rechecking ownership and the exact bytes. */
export async function publishVerified(root: string, repo: string, target: string, proof: PageProof, check: () => Promise<void>, destination = repo): Promise<void> {
  const live = join(destination, "packages/console/dist");
  const [page, current] = await Promise.all([checkPage(root, repo, target, proof), matchesPage(live, proof.hashes)]);
  if (current) return check();
  const temp = await mkdtemp(join(root, ".publish-"));
  try {
    for (const name of PAGE_FILES) await copyFile(join(page, name), join(temp, name));
    await mkdir(live, { recursive: true });
    await directory(live);
    await publishPage(temp, live, undefined, proof.hashes, async () => {
      await checkPage(root, repo, target, proof);
      await check();
    });
  } finally {
    await discardPage(temp);
  }
}
