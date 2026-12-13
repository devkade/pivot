// The `main` channel of a release installation: which release is published, and the tool that deploys it. A release
// installation has no git history to count, so its remote side is the published release set, read through `gh`; and its
// write side is `pivot update`, which stages the artifact from the release, verifies its pin and commit, migrates the
// settings under a backup, restarts the LaunchAgent and rolls back when readiness fails. This module adds no second
// deploy path: it reads the one `pivot update` would select and starts that tool.

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { UpdateReply } from "./update-apply.ts";
import type { UpdateState, UpdateVersion } from "./update-check.ts";

/** The release archive and its manifest: a release this tool can install has both. */
const ARCHIVE = "pivot-runtime.tar.gz";
const MANIFEST = "pivot-release.json";
const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** One read of the published set an hour: `gh` is a network call and the chip polls every minute. */
const PUBLISHED_EVERY_MS = 60 * 60_000;
const GITHUB_REPO = "devkade/pivot";

/** One command's answer, as the caller reads it. */
export interface CommandAnswer {
  readonly ok: boolean;
  readonly output: string;
}

/** Runs one command and answers with its output; a test passes its own instead of reaching `gh`. */
export type Command = (command: string, args: readonly string[]) => Promise<CommandAnswer>;

type Parts = readonly [bigint, bigint, bigint];

function partsOf(tag: string): Parts | undefined {
  const match = STABLE_TAG.exec(tag);
  return match === null ? undefined : [BigInt(match[1] ?? 0), BigInt(match[2] ?? 0), BigInt(match[3] ?? 0)];
}

function newer(a: Parts, b: Parts): boolean {
  for (let at = 0; at < 3; at += 1) {
    const left = a[at] ?? 0n;
    const right = b[at] ?? 0n;
    if (left !== right) return left > right;
  }
  return false;
}

/** Stable identity only while the update panel offers a newer target. */
export function availableUpdateId(state: UpdateState): string | undefined {
  if (state.block || state.problem || state.fetchError || (state.prepare && state.prepare.phase !== "idle")) return undefined;
  if (state.kind === "checkout") return state.behind > 0 ? state.versions.newest?.commit : undefined;
  if (state.kind !== "release") return undefined;
  const tag = state.versions.newest?.tag;
  const remote = partsOf(tag ?? "");
  const local = partsOf(state.versions.installed?.tag ?? "");
  return remote && local && newer(remote, local) ? tag : undefined;
}

/**
 * The newest published stable release that carries a runtime artifact: the same set `pivot update` selects from.
 * `gh release list` cannot name a release's assets (its JSON fields stop at the release's own metadata), so this reads
 * the releases REST API, the one listing that carries both the tag and the files a release installation needs. Drafts
 * and prereleases are left out, and a release missing either file cannot be installed.
 */
export async function newestPublishedRelease(gh: Command): Promise<UpdateVersion | undefined> {
  const answer = await gh("gh", ["api", `repos/${GITHUB_REPO}/releases?per_page=30`]);
  if (!answer.ok) throw new Error(answer.output.trim() || "gh api releases failed");
  const released = JSON.parse(answer.output) as readonly {
    readonly tag_name?: unknown;
    readonly draft?: unknown;
    readonly prerelease?: unknown;
    readonly assets?: readonly { readonly name?: unknown }[];
  }[];
  let best: { readonly tag: string; readonly parts: Parts } | undefined;
  for (const entry of released) {
    const tag = typeof entry.tag_name === "string" ? entry.tag_name : "";
    const parts = partsOf(tag);
    if (parts === undefined || entry.draft === true || entry.prerelease === true) continue;
    const names = (entry.assets ?? []).map((asset) => asset.name);
    if (!names.includes(ARCHIVE) || !names.includes(MANIFEST)) continue;
    if (best === undefined || newer(parts, best.parts)) best = { tag, parts };
  }
  return best === undefined ? undefined : { version: best.tag.slice(1), tag: best.tag };
}

/**
 * The published release set, read at most once an hour. A read that fails throws again from the standing answer, so the
 * chip can say why nothing was compared instead of drawing a release installation as one with nothing to update.
 */
export interface ReleaseWatch {
  read(): Promise<UpdateVersion | undefined>;
  forget(): void;
}

/** One standing read of the newest published release, for a release installation's `main` channel. */
export function createReleaseWatch({ gh, now = Date.now, everyMs = PUBLISHED_EVERY_MS }: { readonly gh: Command; readonly now?: () => number; readonly everyMs?: number }): ReleaseWatch {
  let last: { readonly at: number; readonly release?: UpdateVersion; readonly error?: string } | undefined;
  return {
    async read() {
      if (last !== undefined && now() - last.at < everyMs) {
        if (last.error !== undefined) throw new Error(last.error);
        return last.release;
      }
      try {
        const release = await newestPublishedRelease(gh);
        last = { at: now(), release };
        return release;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        last = { at: now(), error: message };
        throw new Error(message);
      }
    },
    forget() {
      last = undefined;
    },
  };
}

/** Where the launcher sits, and where an update run's own words go: the release tool writes them, not the host. */
export interface ReleasePaths {
  readonly launcher: string;
  readonly log: string;
}

/**
 * The launcher `pivot install` wrote, and the log file an update started from the console writes into: this instance's
 * own log directory when a caller names one, so a lab or development home does not append to prod's.
 */
export function releasePathsOf({
  env = process.env,
  home = homedir(),
  log,
}: { readonly env?: Readonly<Record<string, string | undefined>>; readonly home?: string; readonly log?: string } = {}): ReleasePaths {
  return {
    launcher: env.PIVOT_LAUNCHER ?? join(home, ".local/bin/pivot"),
    log: log ?? join(home, ".pivot/bot/state/logs/pivot-update.log"),
  };
}

/** Starts one command in the background, its output going to `log`; a test passes its own instead of spawning. */
export type Detach = (command: string, args: readonly string[], log: string) => void;

const spawnDetached: Detach = (command, args, log) => {
  mkdirSync(dirname(log), { recursive: true });
  const out = openSync(log, "a");
  const child = spawn(command, [...args], { detached: true, stdio: ["ignore", out, out] });
  // A launcher that cannot start writes its own words where the tool's output goes: nobody is left guessing why the
  // service came back on the same release.
  child.on("error", (error: Error) => {
    try {
      appendFileSync(log, `${new Date().toISOString()} pivot update could not start: ${error.message}\n`);
    } catch {
      // The log itself is unwritable: the service is still serving, which is what matters.
    }
  });
  child.unref();
};

/**
 * Starts `pivot update` from the console. It is started detached because the release tool stops this very service before
 * it activates a release, so its parent may be gone before it finishes; its own output goes to a file a person can read
 * while the service is down. The tool selects, verifies, migrates and activates the release itself. A launcher that is
 * not there is refused in words rather than answered with a start that never happens.
 */
export function launchReleaseUpdate({
  paths = releasePathsOf(),
  detach = spawnDetached,
  exists = existsSync,
}: { readonly paths?: ReleasePaths; readonly detach?: Detach; readonly exists?: (path: string) => boolean } = {}): UpdateReply {
  if (!exists(paths.launcher)) return { result: "refused", detail: `릴리스 런처를 찾지 못했습니다: ${paths.launcher}` };
  detach(paths.launcher, ["update"], paths.log);
  return { result: "started", detail: paths.log };
}
