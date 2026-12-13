// The external launcher owns selection, locking, activation and the durable result.
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ReleaseResult, UpdateState, UpdateVersion } from "./update-check.ts";

const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** One read of the published set an hour: `gh` is a network call and the chip polls every minute. */
const PUBLISHED_EVERY_MS = 60 * 60_000;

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

/** A pin is opaque to the browser. The launcher recomputes it under the installation lock. */
export async function newestPublishedRelease(run: Command, launcher: string, root: string): Promise<UpdateVersion> {
  const answer = await run(launcher, ["check", "--json"]);
  if (!answer.ok) throw new Error(answer.output || "pivot check --json failed");
  const value = JSON.parse(answer.output);
  if (typeof value.tag !== "string" || !STABLE_TAG.test(value.tag) || typeof value.pin !== "string" || !value.pin || value.root !== root) {
    throw new Error("릴리스 런처와 실행 중인 설치 경로를 확인하세요");
  }
  return { version: value.tag.slice(1), tag: value.tag, commit: value.commit, pin: value.pin };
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

type LaunchReply = { readonly result: "started" | "refused"; readonly detail: string };

/** Read the launcher’s atomic result independently of the cached release listing. */
export async function releaseResult(state: string): Promise<ReleaseResult | undefined> {
  try {
    const result = JSON.parse(await readFile(join(state, "release-update.json"), "utf8"));
    if (!Number.isFinite(result?.at) || !["running", "complete", "failed"].includes(result.stage) ||
        (result.tag !== undefined && (typeof result.tag !== "string" || !STABLE_TAG.test(result.tag))) ||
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
      child.once("exit", refuse);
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
