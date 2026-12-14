// The external launcher owns selection, locking, activation and the durable result.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { ReleaseResult, UpdateState, UpdateVersion } from "./update-check.ts";
import type { ReleasePolicy } from "../update/policy.ts";
import { newerRelease, releaseVersion, stableTag } from "../update/versions.ts";

/** One read of the published set an hour: `gh` is a network call and the chip polls every minute. */
const PUBLISHED_EVERY_MS = 60 * 60_000;

/** One command's answer, as the caller reads it. */
export interface CommandAnswer {
  readonly ok: boolean;
  readonly output: string;
}

/** Runs one command and answers with its output; a test passes its own instead of reaching `gh`. */
export type Command = (command: string, args: readonly string[]) => Promise<CommandAnswer>;

/** Keep the launcher's tag and pin together. A recommendation can only narrow that choice. */
export function policyBlock(state: UpdateState, policy: ReleasePolicy): string | undefined {
  const installed = state.versions.installed?.tag;
  const candidate = state.versions.newest?.tag;
  if (!stableTag(installed) || !stableTag(candidate)) return undefined;
  const diagnostic = "업데이트 정책을 확인할 수 없어 릴리스 정보만 표시합니다";
  try {
    const { targetId, explanation } = policy({ installed, candidate });
    if (typeof explanation !== "string" || !explanation.trim()) return diagnostic;
    if (targetId === undefined) return newerRelease(candidate, installed) ? explanation : undefined;
    if (targetId !== candidate || !newerRelease(candidate, installed)) return diagnostic;
    return undefined;
  } catch {
    return diagnostic;
  }
}

/** Notifications can advertise a newer release even when this Host cannot launch it. */
export function availableUpdateId(state: UpdateState): string | undefined {
  if (state.block || state.problem || state.fetchError || (state.prepare && state.prepare.phase !== "idle")) return undefined;
  if (state.kind === "checkout") return state.behind > 0 ? state.versions.newest?.commit : undefined;
  if (state.kind !== "release") return undefined;
  const tag = state.versions.newest?.tag;
  const installed = state.versions.installed?.tag;
  return stableTag(tag) && stableTag(installed) && newerRelease(tag, installed) ? tag : undefined;
}

/** A pin is opaque to the browser. The launcher recomputes it under the installation lock. */
export async function newestPublishedRelease(run: Command, launcher: string, root: string): Promise<UpdateVersion> {
  const answer = await run(launcher, ["check", "--json"]);
  if (!answer.ok) throw new Error(answer.output || "pivot check --json failed");
  const value = JSON.parse(answer.output);
  const release = releaseVersion(value);
  if (!release || typeof value.pin !== "string" || !value.pin || value.root !== root) {
    throw new Error("릴리스 런처와 실행 중인 설치 경로를 확인하세요");
  }
  return { ...release, pin: value.pin };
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
export function createReleaseWatch({ run, launcher, root, now = Date.now, everyMs = PUBLISHED_EVERY_MS }: { readonly run: Command; readonly launcher: string; readonly root: string; readonly now?: () => number; readonly everyMs?: number }): ReleaseWatch {
  let last: { readonly at: number; readonly release?: UpdateVersion; readonly error?: string } | undefined;
  return {
    async read() {
      if (last !== undefined && now() - last.at < everyMs) {
        if (last.error !== undefined) throw new Error(last.error);
        return last.release;
      }
      try {
        const release = await newestPublishedRelease(run, launcher, root);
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
  readonly installDir?: string;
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
  root,
}: { readonly root?: string; readonly env?: Readonly<Record<string, string | undefined>>; readonly home?: string; readonly log?: string } = {}): ReleasePaths {
  return {
    ...(root && basename(dirname(root)) === "releases" && { installDir: dirname(dirname(root)) }),
    launcher: env.PIVOT_LAUNCHER ?? join(home, ".local/bin/pivot"),
    log: log ?? join(home, ".pivot/bot/state/logs/pivot-update.log"),
  };
}

type LaunchReply = { readonly result: "started" | "refused"; readonly detail: string };

/** Read the launcher’s atomic result independently of the cached release listing. */
export async function releaseResult(state: string): Promise<ReleaseResult | undefined> {
  try {
    const result = JSON.parse(await readFile(join(state, "release-update.json"), "utf8"));
    if (!Number.isFinite(result?.at) || !["running", "complete", "failed"].includes(result.stage) ||
        (result.tag !== undefined && !stableTag(result.tag)) ||
        (result.detail !== undefined && typeof result.detail !== "string")) throw new Error("invalid release update result");
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/** Acknowledge only once the detached launcher has taken the lock and recorded the job. */
export async function launchReleaseUpdate(paths: ReleasePaths, tag: string, pin: string, env: NodeJS.ProcessEnv): Promise<LaunchReply> {
  mkdirSync(dirname(paths.log), { recursive: true });
  const out = openSync(paths.log, "a", 0o600);
  try {
    return await new Promise<LaunchReply>((resolve) => {
      const child = spawn(paths.launcher, ["update", tag, "--pin", pin], {
        env: { ...env, PIVOT_UPDATE_ACK: "3" }, detached: true, stdio: ["ignore", out, out, "pipe"],
      });
      const ack = child.stdio[3];
      const refuse = () => resolve({ result: "refused", detail: `런처 또는 설치 잠금을 확인하세요. ${paths.log}` });
      child.once("error", refuse);
      // Exit can precede data already buffered on fd 3. Close waits for the pipe to drain.
      child.once("close", refuse);
      ack?.once("error", refuse);
      ack?.once("data", () => {
        ack.destroy();
        child.unref();
        resolve({ result: "started", detail: paths.log });
      });
    });
  } finally {
    closeSync(out);
  }
}
