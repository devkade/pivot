// The update a person asked for: the pull, the install and the page's build, and then the restart as its own step.
// Nothing here runs on its own. Read-only counting lives in update-check.ts; this module writes only after an action,
// holds the supervisor's pause marker while it does so (a pull changes the files the supervisor watches, and a swap
// nobody chose is not an update), and never restarts anything except by the supervisor's own swap request.
//
// The two steps are separate on purpose: `apply` makes the tree current and leaves the running process alone, and
// `restart` is what activates it — now, once the running work ends, or not at all.

import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { discardPage, stagePage } from "../console-page.ts";
import {
  buildOwedNow,
  tracksChannel,
  createUpdateWatch,
  fetchOrigin,
  installOwedNow,
  gitIn,
  takeUpdateLock,
  updateLockPath,
  type Git,
  type UpdateBlock,
  type UpdateChannel,
  type UpdateNeed,
  type UpdatePrepareState,
  type UpdateState,
  type UpdateVersion,
} from "./update-check.ts";

/** How often a running apply says it is alive, so a long install is not read as a lock left behind. */
const LOCK_REFRESH_MS = 30_000;
/** How often a queued restart looks again for the work it waits for: a slow clock, since a Ticket can run for hours. */
export const IDLE_EVERY_MS = 15_000;

/** What a person asked the update chip to do. */
export type UpdateAction =
  | { readonly kind: "apply" }
  | { readonly kind: "restart"; readonly when: "now" | "after-work" }
  | { readonly kind: "cancel" };

/** What an action answered at once: the work itself reports through `prepare` on the next read. */
export interface UpdateReply {
  readonly result: "started" | "current" | "restarting" | "queued" | "canceled" | "refused";
  /** Why it was refused, in words a person reads: a block's name, or the tool's own words. */
  readonly detail?: string;
}

/** The marker that keeps the supervisor from applying a change it did not choose. */
export interface UpdateHold {
  set(reason: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * Build the page into a directory of its own and throw it away. What a press owes is a proven build, not a new page: the
 * live `dist` stays the one the running host serves, so a second tab or a refresh before the restart cannot load the new
 * console in front of the old API. The restart's own gate builds and publishes the page it is about to serve.
 */
export async function buildUntouched(
  root: string,
  stage: (repo: string) => Promise<{ readonly ok: boolean; readonly dir?: string; readonly output: string }> = stagePage,
  discard: (staged: string) => Promise<void> = discardPage,
): Promise<{ readonly ok: boolean; readonly output: string }> {
  const built = await stage(root);
  if (!built.ok || built.dir === undefined) return { ok: false, output: built.output };
  await discard(built.dir);
  return { ok: true, output: built.output };
}

/** One command run in the checkout; stdout and stderr, and whether it succeeded. */
export type Runner = (command: string, args: readonly string[]) => Promise<{ readonly ok: boolean; readonly output: string }>;

/** What the panel reads and writes with: the tree, the channel, the commands, and the supervisor's two doors. */
export interface UpdatePanelOptions {
  /** The tree an update writes: the checkout, or an installed release. */
  readonly root: string;
  /** `update.channel`: `auto` follows `dev` for a checkout and `main` for a release installation. */
  readonly channel?: "auto" | UpdateChannel;
  /** What this process runs, recorded at boot, so the chip can say a restart is what is missing. */
  readonly running?: UpdateVersion & { readonly startedAt: number };
  readonly now?: () => number;
  readonly git?: Git;
  /** Runs the install in the checkout. The default is `execFile` with the checkout as its directory. */
  readonly run?: Runner;
  /** Builds the page without putting it live. The default is console-page.ts's staged build, discarded afterwards. */
  readonly build?: () => Promise<{ readonly ok: boolean; readonly output: string }>;
  /** The supervisor's pause marker. Absent: no supervisor watches this tree, so there is nothing to hold off. */
  readonly hold?: UpdateHold;
  /** Asks the supervisor for a new process; `false` when it did not take the request. Absent: no supervisor. */
  readonly swap?: (reason: string) => boolean;
  /** What work is running now, in words, or undefined when nothing is: what `after-work` waits for. */
  readonly busy?: () => Promise<string | undefined>;
  /** The newest published release, and the release tool's own update, for an installation. */
  readonly newest?: () => Promise<UpdateVersion | undefined>;
  readonly releaseUpdate?: () => Promise<UpdateReply>;
  /** How often a queued restart asks whether the work ended. */
  readonly everyMs?: number;
  readonly delay?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

/** The update chip's whole host side: what the tree is, and what a person's three actions do to it. */
export interface UpdatePanel {
  read(): Promise<UpdateState>;
  act(action: UpdateAction): Promise<UpdateReply>;
  /** Ends a queued restart's waiting; a closing host calls this. */
  close(): Promise<void>;
}

/** The words a block is answered with: the reason an update cannot run here, for a person to act on. */
const BLOCK_TEXT: Readonly<Record<UpdateBlock, string>> = {
  "not-tracking": "대상 채널의 원격 브랜치를 추적하지 않습니다",
  schema: "스키마 변경은 수동 확인이 필요합니다",
  supervisor: "supervisor 자체 변경은 수동 업데이트가 필요합니다",
  protocol: "프로토콜 변경은 수동 확인이 필요합니다",
  unknown: "적용 방법을 확인할 수 없는 파일이 있습니다",
  install: "의존성 설치를 먼저 확인하세요",
  detached: "브랜치에 있지 않은 checkout이라 업데이트할 수 없습니다",
  "other-branch": "이 checkout은 대상 채널의 브랜치가 아닙니다",
  dirty: "커밋하지 않은 변경이 있어 업데이트할 수 없습니다",
  diverged: "이 checkout에만 있는 커밋이 있어 fast-forward가 아닙니다",
  "no-channel": "대상 채널의 원격 브랜치가 없습니다",
  "git-failed": "git을 읽지 못해 업데이트할 수 없습니다",
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function runnerIn(root: string): Runner {
  return (command, args) =>
    new Promise((done) => {
      execFile(command, [...args], { cwd: root, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
        done({ ok: error === null, output: `${stdout}${stderr}`.trimEnd() }),
      );
    });
}

/**
 * The supervisor's pause marker as a file: written while an update is prepared, gone once the person restarted or set the
 * update aside. A boot clears it, since a marker from a process that is gone belongs to no waiting choice.
 */
export function holdAt(path: string): UpdateHold {
  return {
    async set(reason: string) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${process.pid} ${reason}\n`);
    },
    clear: () => rm(path, { force: true }),
  };
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms).unref());

/**
 * One panel per process. A checkout's apply runs under the clone-wide lock, takes the pause marker first, and reports
 * every failure as a `failed` prepare with the command's own words; a release installation hands the work to
 * `pivot update`, the tool that stages, verifies and activates a published release.
 */
export function createUpdatePanel(options: UpdatePanelOptions): UpdatePanel {
  const now = options.now ?? Date.now;
  const run = options.run ?? runnerIn(options.root);
  const build = options.build ?? (() => buildUntouched(options.root));
  const delay = options.delay ?? sleep;
  const log = options.log ?? (() => undefined);
  const everyMs = options.everyMs ?? IDLE_EVERY_MS;
  const watch = createUpdateWatch({
    root: options.root,
    now,
    ...(options.git === undefined ? {} : { git: options.git }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
    ...(options.running === undefined ? {} : { running: options.running }),
    ...(options.newest === undefined ? {} : { newest: options.newest }),
  });
  // The git an apply writes with: a plain read only counts, while an apply fetches past the hour and merges.
  const git = options.git ?? gitIn(options.root);

  let prepare: UpdatePrepareState | undefined;
  let applying = false;
  let closed = false;
  // Once an apply has moved the tree, this process owes it an activation: the marker stays for every later failure too, so
  // a retry that fails before it touches anything cannot unlock a checkout the running generation is already behind.
  let moved = false;
  // Every cancel and every new request replaces the queued intent, so a waiter that wakes up late cannot act on an
  // instruction a person has already taken back.
  let restartIntent = 0;
  // A cancellation must clear the marker after any in-flight restoration, before a newer apply takes it.
  let marker = Promise.resolve();
  function changeMarker(reason?: string): Promise<void> {
    const next = marker.then(() => reason === undefined ? options.hold?.clear() : options.hold?.set(reason));
    marker = next.catch(() => undefined);
    return next;
  }

  const record = (state: UpdateState): UpdatePrepareState => prepare ?? { phase: "idle", channel: state.channel, did: [], at: 0 };

  // A cache expiry during the press must not approve a newer commit than the panel last showed.
  let shown: string | undefined;
  async function read(): Promise<UpdateState> {
    const state = await watch.read();
    shown = state.versions.newest?.commit;
    return { ...state, prepare: record(state) };
  }

  const stale = (intent: number): boolean => closed || intent !== restartIntent;
  const manual = "supervisor 없이 실행 중인 경우 Pivot을 직접 재시작하세요";

  async function requestRestart(channel: UpdateChannel, intent: number): Promise<UpdateReply> {
    if (!options.swap) return { result: "refused", detail: manual };
    let detail = `재시작 요청이 거절됐습니다. ${manual}`;
    try {
      await changeMarker();
      if (stale(intent)) return { result: "canceled" };
      if (options.swap(reasonOf())) {
        markRestart("now", channel);
        return { result: "restarting" };
      }
      await changeMarker(`an update to ${channel} waits for a restart`);
    } catch (error) {
      detail = `재시작 요청에 실패했습니다: ${messageOf(error)}`;
    }
    if (stale(intent)) return { result: "canceled" };
    if (prepare?.restart) {
      const { restart, ...base } = prepare;
      prepare = { ...base, error: detail };
    }
    return { result: "refused", detail };
  }

  // A restart is a fact about the prepared update (or about code on disk the process has not loaded); the record keeps
  // the channel it belongs to, so a reader never has to guess which line it was for.
  function restartBase(channel: UpdateChannel): UpdatePrepareState {
    // A restart of code this process never prepared carries no prepared update with it: its own phase keeps the chip from
    // claiming an update was installed.
    return prepare === undefined || prepare.phase === "idle" ? { phase: "restarting", channel, did: [], at: now() } : prepare;
  }

  function markRestart(when: "now" | "after-work", channel: UpdateChannel, waitingFor?: string): void {
    const { error, ...ready } = restartBase(channel);
    prepare = { ...ready, restart: { when, requestedAt: now(), ...(waitingFor === undefined ? {} : { waiting: waitingFor }) } };
  }

  async function applyCheckout(state: UpdateState): Promise<void> {
    applying = true;
    prepare = { phase: "preparing", channel: state.channel, at: now(), did: [] };
    let lock: Awaited<ReturnType<typeof takeUpdateLock>> | undefined;
    let beat: NodeJS.Timeout | undefined;
    try {
      const common = (await git("rev-parse", "--path-format=absolute", "--git-common-dir")).trim();
      lock = await takeUpdateLock(updateLockPath(common), now());
      if (!lock.taken) throw new Error("다른 Pivot이 같은 checkout을 만지고 있습니다. 잠시 뒤 다시 시도하세요");
      beat = setInterval(() => void lock?.refresh(now()), LOCK_REFRESH_MS);
      beat.unref();
      // The marker goes down before anything writes: the supervisor watches this tree, and the pull's own files are not a
      // change a person chose to apply.
      await changeMarker(`an update to ${state.channel} is being prepared`);

      const approved = state.versions.newest?.commit;
      await fetchOrigin(git, state.channel);
      const tip = (await git("rev-parse", "--verify", `refs/remotes/origin/${state.channel}`)).trim();
      if (!approved || tip !== approved) throw new Error("원격 대상이 바뀌었습니다. 업데이트를 다시 확인하세요");
      // The plan is valid only for the same two immutable endpoints that the check compared.
      const from = (await git("rev-parse", "HEAD")).trim();
      if (from !== state.versions.installed?.commit) throw new Error("checkout이 바뀌었습니다. 업데이트를 다시 확인하세요");
      const branch = (await git("symbolic-ref", "--short", "-q", "HEAD").catch(() => "")).trim();
      if (branch !== state.channel) throw new Error(branch === "" ? BLOCK_TEXT.detached : BLOCK_TEXT["other-branch"]);
      if (!(await tracksChannel(git, state.channel))) throw new Error(BLOCK_TEXT["not-tracking"]);
      if ((await git("status", "--porcelain", "--untracked-files=normal")).trim()) throw new Error(BLOCK_TEXT.dirty);
      const did: UpdateNeed[] = state.needs.filter((need) => need === "deps" || need === "console");
      if (from !== approved) {
        await git("merge", "--ff-only", approved);
        moved = true;
      }
      // The install and the page's build are owed by what changed, and by what this tree already owed: both facts are read
      // again from the tree after the pull, so an update that pulled and then failed at the install finishes the install on
      // its next press instead of finding nothing behind and stopping.
      if (did.includes("deps") || (await installOwedNow(options.root))) {
        const installed = await run("pnpm", ["install", "--frozen-lockfile"]);
        if (!installed.ok) throw new Error(`pnpm install 실패\n${installed.output}`);
        if (!did.includes("deps")) did.push("deps");
      }
      if (did.includes("console") || (await buildOwedNow(options.root, git))) {
        const built = await build();
        if (!built.ok) throw new Error(`콘솔 빌드 실패\n${built.output}`);
        if (!did.includes("console")) did.push("console");
      }
      const to = (await git("rev-parse", "HEAD")).trim();
      const untouched = to === from && did.length === 0;
      prepare = untouched ? { phase: "idle", channel: state.channel, did: [], at: now() } : { phase: "prepared", channel: state.channel, from, to, did, at: now() };
      // Nothing moved and nothing ran: there is no prepared update for the marker to hold anything back for.
      if (untouched) await changeMarker();
      log(`pivot: update to ${state.channel} ${to === from ? "changed nothing" : `moved ${from.slice(0, 7)}..${to.slice(0, 7)}`}`);
    } catch (error) {
      // A tree that never moved owes nothing to the running process, so nothing has to be held back; one that moved keeps
      // the marker until a person restarts or sets the update aside, so the supervisor cannot swap it in behind them.
      if (!moved) await changeMarker();
      prepare = { phase: "failed", channel: state.channel, at: now(), did: [], error: messageOf(error) };
      log(`pivot: the update to ${state.channel} failed: ${messageOf(error)}`);
    } finally {
      watch.forget();
      if (beat !== undefined) clearInterval(beat);
      await lock?.release();
      applying = false;
    }
  }

  /** The swap the supervisor is asked for: what was installed, or code on disk this process never loaded. */
  function reasonOf(): string {
    return prepare?.phase === "prepared" && prepare.from !== undefined && prepare.to !== undefined
      ? `the update ${prepare.from.slice(0, 7)}..${prepare.to.slice(0, 7)} was installed`
      : "the code on disk changed since this process started";
  }

  /**
   * Waits for the work a person asked to finish, then asks the supervisor for the new process. A cancel makes the intent
   * stale, and the check sits after every await: a waiter that wakes up after the person took the restart back asks for
   * nothing, and so does one whose host is closing.
   */
  async function waitForWork(channel: UpdateChannel, intent: number): Promise<void> {
    while (!stale(intent)) {
      await delay(everyMs);
      if (stale(intent)) return;
      const reply = await restartAfterWork(channel, intent);
      if (reply.result !== "queued") return;
    }
  }

  async function restartAfterWork(channel: UpdateChannel, intent: number): Promise<UpdateReply> {
    let waiting: string | undefined;
    try {
      waiting = await options.busy?.();
    } catch (error) {
      if (stale(intent)) return { result: "canceled" };
      const detail = `작업 상태 확인 불가: ${messageOf(error)}`;
      const { restart, ...base } = restartBase(channel);
      prepare = { ...base, error: detail };
      return { result: "refused", detail };
    }
    if (stale(intent)) return { result: "canceled" };
    if (waiting === undefined) return requestRestart(channel, intent);
    if (prepare?.restart) prepare = { ...prepare, restart: { ...prepare.restart, waiting } };
    else markRestart("after-work", channel, waiting);
    return { result: "queued", detail: waiting };
  }

  async function act(action: UpdateAction): Promise<UpdateReply> {
    if (closed) return { result: "refused", detail: "the host is closing" };
    if (action.kind === "cancel") {
      restartIntent += 1;
      prepare = undefined;
      moved = false;
      await changeMarker();
      return { result: "canceled" };
    }
    const generation = restartIntent;
    const approved = shown;
    const state = await watch.read();
    if (action.kind === "restart") {
      if (stale(generation)) return { result: "canceled" };
      if (prepare?.phase !== "prepared" && !state.restartNeeded) return { result: "refused", detail: "재시작할 업데이트가 없습니다" };
      if (prepare?.restart?.when === "now") return { result: "restarting" };
      if (!options.swap) return { result: "refused", detail: manual };
      const intent = ++restartIntent;
      if (action.when === "now") return requestRestart(state.channel, intent);
      const reply = await restartAfterWork(state.channel, intent);
      if (reply.result === "queued") void waitForWork(state.channel, intent);
      return reply;
    }

    // apply
    if (state.kind === "off") return { result: "refused", detail: "update.check가 꺼져 있습니다" };
    if (applying || prepare?.phase === "preparing") return { result: "refused", detail: "이미 업데이트를 준비하고 있습니다" };
    if (state.kind === "release") {
      if (options.releaseUpdate === undefined) return { result: "refused", detail: "릴리스 업데이트를 시작할 수 없습니다" };
      prepare = { phase: "preparing", channel: state.channel, at: now(), did: [] };
      const attempt = prepare;
      const reply = await options.releaseUpdate().catch((error: unknown): UpdateReply => ({ result: "refused", detail: messageOf(error) }));
      if (reply.result === "refused" && prepare === attempt) prepare = undefined;
      return reply;
    }
    if (state.kind !== "checkout") return { result: "refused", detail: "이 트리에서는 업데이트할 수 없습니다" };
    if (state.block !== undefined) return { result: "refused", detail: BLOCK_TEXT[state.block] };
    if (state.problem !== undefined) return { result: "refused", detail: state.detail ?? "origin과 비교하지 못했습니다" };
    if (approved && approved !== state.versions.newest?.commit) return { result: "refused", detail: "원격 대상이 바뀌었습니다. 업데이트를 다시 확인하세요" };
    if (state.behind === 0 && !state.installOwed && !state.buildOwed) return { result: "current" };
    void applyCheckout(state);
    return { result: "started" };
  }

  return {
    read,
    act,
    async close() {
      closed = true;
      restartIntent += 1;
      // A queued restart that never ran must not outlive the process that queued it: the next boot starts on what is on
      // disk, and the marker would only keep the supervisor from applying anything.
      if (prepare?.restart?.when === "after-work") await changeMarker();
    },
  };
}
