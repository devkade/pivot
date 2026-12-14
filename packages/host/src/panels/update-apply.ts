// Prepare a pinned checkout and hand it over only with explicit activation consent.
import { DISK_RESTART } from "../supervisor-protocol.ts";
import { availableUpdateId, policyBlock } from "./update-release.ts";
import { recommendRelease, type ReleasePolicy } from "../update/policy.ts";
import { failed, finished, readRequest, saveRequest, type DevRequest } from "../update/request.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { digest, type stagePage } from "../console-page.ts";
import { begin, discard, owned, stageRoot, withLease } from "../update/journal.ts";
import { cachePage, checkCandidate, checkRange, type Candidate } from "../update/stage.ts";
import {
  createUpdateWatch,
  fetchOrigin,
  gitIn,
  type Git,
  type ReleaseResult,
  type UpdateBlock,
  type UpdateChannel,
  type UpdateNeed,
  type UpdatePrepareState,
  type UpdateState,
  type UpdateVersion,
} from "./update-check.ts";

/** How often a queued restart looks again for the work it waits for: a slow clock, since a Ticket can run for hours. */
export const IDLE_EVERY_MS = 15_000;

/** What a person asked the update chip to do. */
export type UpdateAction =
  | { readonly kind: "release-v1"; readonly pin: string }
  | { readonly kind: "apply"; readonly base?: string; readonly target?: string }
  | { readonly kind: "restart"; readonly when: "now" | "after-work" }
  | { readonly kind: "dev-v2"; readonly requestId: string; readonly base: string; readonly target: string }
  | { readonly kind: "check-dev" }
  | { readonly kind: "cancel"; readonly requestId?: string };

/** What an action answered at once: the work itself reports through `prepare` on the next read. */
export interface UpdateReply {
  readonly result: "started" | "current" | "restarting" | "queued" | "canceled" | "refused";
  /** Why it was refused, in words a person reads: a block's name, or the tool's own words. */
  readonly detail?: string;
}

/** The marker that keeps the supervisor from applying a change it did not choose. */
export interface UpdateHold {
  readonly path?: string;
  set(reason: string): Promise<void>;
  clear(): Promise<void>;
}

/** One command run in the checkout; stdout and stderr, and whether it succeeded. */
export type Runner = (command: string, args: readonly string[]) => Promise<{ readonly ok: boolean; readonly output: string }>;

/** What the panel reads and writes with: the tree, the channel, the commands, and the supervisor's two doors. */
export interface UpdatePanelOptions {
  readonly devRoot?: string;
  readonly localOnly?: boolean;
  /** The tree an update writes: the checkout, or an installed release. */
  readonly root: string;
  /** `update.channel`: `auto` follows `dev` for a checkout and `main` for a release installation. */
  readonly channel?: "auto" | UpdateChannel;
  /** What this process runs, recorded at boot, so the chip can say a restart is what is missing. */
  readonly running?: UpdateVersion & { readonly startedAt: number };
  readonly now?: () => number;
  readonly git?: Git;
  /** pnpm receives the candidate directory explicitly. */
  readonly run?: Runner;
  readonly build?: typeof stagePage;
  /** The supervisor's pause marker. Absent: no supervisor watches this tree, so there is nothing to hold off. */
  readonly hold?: UpdateHold;
  /** Asks the supervisor for a new process; `false` when it did not take the request. Absent: no supervisor. */
  readonly swap?: (reason: string) => boolean;
  /** What work is running now, in words, or undefined when nothing is: what `after-work` waits for. */
  readonly busy?: (mode?: "handover") => Promise<string | undefined>;
  /** The newest published release, and the release tool's own update, for an installation. */
  readonly newest?: () => Promise<UpdateVersion | undefined>;
  readonly releasePolicy?: ReleasePolicy;
  readonly releaseUpdate?: (tag: string, pin: string) => Promise<UpdateReply>;
  readonly releaseResult?: () => Promise<ReleaseResult | undefined>;
  /** How often a queued restart asks whether the work ended. */
  readonly everyMs?: number;
  readonly delay?: (ms: number) => Promise<void>;
  readonly log?: (line: string) => void;
}

/** The update chip's whole host side: what the tree is, and what a person's three actions do to it. */
export interface UpdatePanel {
  swapFailed(): void;
  read(requestId?: string): Promise<UpdateState>;
  act(action: UpdateAction): Promise<UpdateReply>;
  /** Ends a queued restart's waiting; a closing host calls this. */
  close(): Promise<void>;
}

/** The words a block is answered with: the reason an update cannot run here, for a person to act on. */
const BLOCK_TEXT: Readonly<Record<UpdateBlock, string>> = {
  "not-tracking": "대상 채널의 원격 브랜치를 추적하지 않습니다",
  schema: "단방향 DB 전환은 열린 Ticket이 0일 때 별도 동의와 백업이 필요합니다. 복구 시 백업 이후 기록이 사라질 수 있습니다",
  supervisor: "실행 중인 작업을 유지합니다. supervisor를 별도로 재시작하세요",
  protocol: "통신 규약이 변경됐습니다. supervisor를 별도로 재시작하세요",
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

/** A hold's words, with the changed paths that gave it, so a refused sync names what to look at. */
function heldDetail(state: UpdateState, block: UpdateBlock): string {
  const held = state.planHolds?.find((hold) => hold.block === block)?.paths ?? [];
  return held.length === 0 ? BLOCK_TEXT[block] : `${BLOCK_TEXT[block]} (${block}: ${held.join(", ")})`;
}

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
  const token = `${process.pid} ${randomUUID()} `;
  return {
    path,
    async set(reason: string) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${token}${reason}\n`);
    },
    async clear() {
      const current = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!current) return;
      const pid = Number(current.split(" ")[0]);
      if (pid > 0 && !current.startsWith(token)) {
        try {
          process.kill(pid, 0);
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
      }
      await rm(path, { force: true });
    },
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
  const hold = options.hold?.path;
  const delay = options.delay ?? sleep;
  const log = options.log ?? (() => undefined);
  const everyMs = options.everyMs ?? IDLE_EVERY_MS;
  const dev = options.devRoot;
  const watch = createUpdateWatch({
    localOnly: !!dev || !!options.localOnly,
    root: options.root,
    now,
    ...(options.git === undefined ? {} : { git: options.git }),
    ...(options.channel === undefined ? {} : { channel: options.channel }),
    ...(options.running === undefined ? {} : { running: options.running }),
    ...(options.newest === undefined ? {} : { newest: options.newest }),
  });
  // Only the supervisor can advance the checkout, after the explicit restart.
  const git = options.git ?? gitIn(options.root);

  let prepare: UpdatePrepareState | undefined;
  let applying = false;
  let closed = false;
  let candidate: { root: string; job: Candidate } | undefined;
  let approval: { base: string; target: string } | undefined;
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

  async function read(requestId?: string, policy = options.releasePolicy ?? recommendRelease): Promise<UpdateState> {
    const latest = dev && await readRequest(dev);
    const request = dev && requestId ? await readRequest(dev, requestId) : latest;
    if (request && finished(request) && request.requestId !== lastSeen) {
      lastSeen = request.requestId;
      watch.forget();
    }
    const state = await watch.read();
    if (state.kind === "release") {
      const result = await options.releaseResult?.();
      const denied = policyBlock(state, policy);
      const blocked = options.releaseUpdate ? undefined : "자동 전환에는 현재 프로토콜을 지원하는 supervisor와 외부 런처가 필요합니다. 터미널에서 서비스를 확인하세요.";
      return { ...state, releaseBlocked: denied ?? blocked, releaseResult: result,
        ...(denied && { versions: { ...state.versions, newest: { ...state.versions.newest, pin: undefined } } }),
        prepare: result?.stage === "running" ? { phase: "preparing", channel: "main", at: result.at, did: [] } : record(state) };
    }
    const supported = dev && state.kind === "checkout" && state.channel === "dev";
    const current = latest && latest.stage === "complete" && latest.target === state.versions.installed?.commit && !state.block;
    return { ...state, prepare: record(state), ...(supported && { devUpdate: 2 as const }), ...(request && { request }),
      ...(current && { restartNeeded: false, buildOwed: false, activeInstalled: true }) };
  }
  let lastSeen: string | undefined;

  const stale = (intent: number): boolean => closed || intent !== restartIntent;
  const manual = "호환되는 supervisor 없이 실행 중인 경우 Pivot을 직접 재시작하세요";

  async function requestRestart(channel: UpdateChannel, intent: number): Promise<UpdateReply> {
    if (!options.swap) return { result: "refused", detail: manual };
    let detail = `재시작 요청이 거절됐습니다. ${manual}`;
    try {
      if (candidate) {
        const { root, job } = candidate;
        await withLease(git, now, async (check) => {
          await fetchOrigin(git, channel);
          await checkCandidate(root, job);
          await checkRange(git, job);
          await check();
        });
        if (stale(intent)) return { result: "canceled" };
      }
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
    if (prepare && (prepare.restart || candidate)) {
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

  async function applyCheckout(state: UpdateState, base: string, target: string, intent: number, request?: DevRequest): Promise<void> {
    applying = true;
    approval = { base, target };
    const { channel } = state;
    prepare = { phase: "preparing", channel, at: now(), did: [] };
    const progress = async (stage: DevRequest["stage"], waiting?: string) => {
      if (!request || !dev || stale(intent)) return;
      request = { requestId: request.requestId, base, target, at: request.at, safe: base, stage, ...(waiting && { waiting }) };
      writing = saveRequest(dev, request);
      await writing;
    };
    let inactive: { root: string; id: string } | undefined;
    try {
      const ready = await withLease(git, now, async (check) => {
        if (stale(intent)) return;
        await changeMarker(`an update to ${channel} is being prepared`);
        await fetchOrigin(git, channel);
        await checkRange(git, { base, target, channel });
        await check();
        if (stale(intent)) return;
        const gitDir = (await git("rev-parse", "--absolute-git-dir")).trim();
        const root = await stageRoot(hold ?? join(gitDir, "update.hold"));
        const id = await begin(root);
        inactive = { root, id };
        const dir = await owned(root, id);
        const repo = join(dir, "repo");
        await git("clone", "--quiet", "--local", "--no-hardlinks", "--no-checkout", "--", options.root, repo);
        await gitIn(repo)("checkout", "--quiet", "--detach", target);
        const did: UpdateNeed[] = [];
        if (state.installOwed || state.needs.includes("deps")) did.push("deps");
        if (state.buildOwed || state.needs.includes("console") || (request && state.restartNeeded)) did.push("console");
        const install = !request && did.includes("deps") ? "manual" : state.needs.length || did.length ? "isolated" : "unchanged";
        if (install !== "unchanged") {
          await progress("installing");
          const installed = await run("pnpm", ["--dir", repo, "install", "--frozen-lockfile"]);
          if (!installed.ok) throw new Error(`pnpm install 실패\n${installed.output}`);
        }
        if (stale(intent)) return;
        if (did.includes("console")) await progress("building");
        const page = did.includes("console") ? await cachePage(root, repo, target, options.build) : undefined;
        const job: Candidate = { id, base, target, channel, install, ...(request && { requestId: request.requestId, restart: state.restartNeeded }), ...(page && { page }) };
        await writeFile(join(dir, "candidate.json"), JSON.stringify(job), { flag: "wx" });
        await checkCandidate(root, job);
        await checkRange(git, job);
        await check();
        if (stale(intent)) return;
        return { root, job, did };
      });
      if (ready && !stale(intent)) {
        if (request && dev) {
          await progress("checking");
          const deadline = now() + 5_000;
          while (!stale(intent)) {
            const waiting = await options.busy?.("handover");
            if (stale(intent)) return;
            if (waiting && now() < deadline) {
              if (request.waiting !== waiting) await progress("waiting", waiting);
              await Promise.race([delay(Math.min(500, everyMs)), withdrawn.promise]);
              continue;
            }
            await progress("checking");
            await withLease(git, now, async (check) => {
              await fetchOrigin(git, "dev");
              await checkRange(git, ready.job);
              await checkCandidate(dev, ready.job);
              await check();
            });
            break;
          }
          if (stale(intent)) return;
          transferring = true;
          await progress("handover");
          await changeMarker();
          if (!options.swap?.(`dev-v2 ${request.requestId} ${ready.job.id} ${digest(JSON.stringify(ready.job))}`)) throw new Error("update unsupported");
          inactive = undefined;
          return;
        }
        candidate = ready;
        inactive = undefined;
        prepare = { phase: "prepared", channel, from: base, to: target, did: ready.did, at: now() };
      }
    } catch (error) {
      // A failed status enables retry. Finish retiring this candidate before exposing it.
      if (inactive) {
        await discard(inactive.root, inactive.id).catch((failure) => log(messageOf(failure)));
        inactive = undefined;
      }
      if (!stale(intent)) {
        await changeMarker().catch((failure) => log(messageOf(failure)));
        if (request && dev) {
          if (stale(intent)) return;
          writing = saveRequest(dev, failed(request));
          await writing;
          log(`pivot: dev update failed at ${request.stage}`);
          return;
        }
        if (!stale(intent)) prepare = { phase: "failed", channel, at: now(), did: [], error: messageOf(error) };
        log(`pivot: the update to ${channel} failed: ${messageOf(error)}`);
      }
    } finally {
      if (inactive) await discard(inactive.root, inactive.id).catch((error) => log(messageOf(error)));
      if (request) prepare = undefined;
      if (!candidate) approval = undefined;
      watch.forget();
      applying = false;
    }
  }

  function reasonOf(): string {
    return candidate ? `update ${candidate.job.id} ${digest(JSON.stringify(candidate.job))}` : DISK_RESTART;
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

  let withdrawn = Promise.withResolvers<void>();
  let writing = Promise.resolve();
  let transferring = false;
  let task: Promise<void> | undefined;
  let actions = Promise.resolve();
  async function act(action: UpdateAction, policy: ReleasePolicy): Promise<UpdateReply> {
    const previous = dev ? await readRequest(dev) : undefined;
    const refused: UpdateReply = { result: "refused", detail: "진행 중인 요청이나 업데이트 대상이 바뀌었습니다. 다시 확인하세요" };
    if (action.kind === "dev-v2" && dev) {
      const known = await readRequest(dev, action.requestId);
      if (known) return known.base === action.base && known.target === action.target ? { result: "started" } : refused;
    }
    if (dev && previous && !finished(previous)) {
      if (action.kind !== "cancel" || action.requestId !== previous.requestId || transferring || !task) return refused;
      ++restartIntent;
      withdrawn.resolve();
      await changeMarker();
      await writing;
      await saveRequest(dev, { ...previous, stage: "canceled" });
      return { result: "canceled" };
    }
    if (action.kind === "cancel" && action.requestId) return refused;
    if (action.kind === "check-dev") {
      if (!(await read()).devUpdate || applying || candidate) return refused;
      try {
        await withLease(git, now, () => fetchOrigin(git, "dev"));
        watch.forget();
        return { result: "current", detail: "origin/dev를 확인했습니다" };
      } catch { return { result: "refused", detail: "origin/dev 확인 실패" }; }
    }
    if (closed) return { result: "refused", detail: "the host is closing" };
    if (action.kind === "cancel") {
      if (prepare?.restart?.when === "now") return { result: "refused", detail: "이미 supervisor에 재시작을 요청해 취소할 수 없습니다" };
      restartIntent += 1;
      prepare = undefined;
      const old = candidate;
      candidate = undefined;
      approval = undefined;
      await changeMarker();
      if (old) await discard(old.root, old.job.id);
      return { result: "canceled" };
    }
    const generation = restartIntent;
    // Syncing code already on disk needs neither a changelog nor a scan of Console
    // build inputs. The supervisor checks the actual range and install before swap.
    if (action.kind === "restart" && action.when === "now" && dev && options.channel !== "main" && options.running?.commit &&
        !candidate && !applying && !prepare?.restart && previous?.stage !== "complete") {
      const head = (await git("rev-parse", "HEAD")).trim();
      if (stale(generation)) return { result: "canceled" };
      if (head && head !== options.running.commit) return requestRestart("dev", ++restartIntent);
    }
    const state = await read(undefined, policy);
    if (action.kind === "release-v1") {
      const tag = availableUpdateId(state);
      if (state.kind !== "release" || state.releaseBlocked || !tag || !options.releaseUpdate || state.restartNeeded || stale(generation) ||
          !action.pin || action.pin !== state.versions.newest?.pin) return refused;
      return options.releaseUpdate(tag, action.pin).catch((error: unknown): UpdateReply => ({ result: "refused", detail: messageOf(error) }));
    }
    if (state.kind === "release") return refused;
    if (action.kind === "restart") {
      if (stale(generation)) return { result: "canceled" };
      if (prepare?.phase === "preparing" || (prepare?.phase !== "prepared" && !state.restartNeeded)) return { result: "refused", detail: "재시작할 업데이트가 없습니다" };
      if (candidate?.job.install === "manual") return { result: "refused", detail: "의존성 변경은 수동 업데이트가 필요합니다" };
      if (prepare?.restart?.when === "now") return { result: "restarting" };
      if (!options.swap) return { result: "refused", detail: manual };
      const intent = ++restartIntent;
      if (action.when === "now") return requestRestart(state.channel, intent);
      const reply = await restartAfterWork(state.channel, intent);
      if (reply.result === "queued") void waitForWork(state.channel, intent);
      return reply;
    }

    if (action.kind === "dev-v2") {
      if (state.block !== undefined) return { result: "refused", detail: heldDetail(state, state.block) };
      if (!dev || !state.devUpdate || !options.swap || applying || prepare?.restart || state.problem ||
          action.base !== state.versions.installed?.commit || action.target !== state.versions.newest?.commit ||
          (candidate && (candidate.job.base !== action.base || candidate.job.target !== action.target))) return refused;
      if (candidate) {
        await discard(candidate.root, candidate.job.id);
        candidate = undefined;
      }
      const request: DevRequest = { requestId: action.requestId, base: action.base, target: action.target, at: now(), stage: "checking", safe: action.base };
      await saveRequest(dev, request);
      transferring = false;
      withdrawn = Promise.withResolvers<void>();
      task = applyCheckout(state, action.base, action.target, ++restartIntent, request);
      void task.catch(() => log("pivot: dev update journal unavailable"));
      return { result: "started" };
    }
    if (approval) return action.base === approval.base && action.target === approval.target ? { result: "started" } : { result: "refused", detail: "다른 업데이트를 준비하고 있습니다" };
    if (stale(generation)) return { result: "canceled" };
    if (state.kind === "off") return { result: "refused", detail: "update.check가 꺼져 있습니다" };
    if (applying || prepare?.phase === "preparing") return { result: "refused", detail: "이미 업데이트를 준비하고 있습니다" };
    if (state.kind !== "checkout") return { result: "refused", detail: "이 트리에서는 업데이트할 수 없습니다" };
    if (state.block !== undefined) return { result: "refused", detail: heldDetail(state, state.block) };
    if (state.problem !== undefined) return { result: "refused", detail: state.detail ?? "origin과 비교하지 못했습니다" };
    if (!action.base || !action.target || action.base !== state.versions.installed?.commit || action.target !== state.versions.newest?.commit) {
      return { result: "refused", detail: "화면에 표시한 업데이트 범위가 현재 checkout과 일치하지 않습니다. 새로고침 후 다시 확인하세요" };
    }
    if (state.behind === 0 && !state.installOwed && !state.buildOwed) return { result: "current" };
    void applyCheckout(state, action.base, action.target, ++restartIntent);
    return { result: "started" };
  }

  return {
    read,
    act(action) {
      // Capture the implementation before any queue or I/O. Reloads affect only later requests.
      const policy = options.releasePolicy ?? recommendRelease;
      if (!dev || (action.kind === "cancel" && !action.requestId && !task)) return act(action, policy);
      const reply = actions.then(() => act(action, policy));
      actions = reply.then(() => undefined, () => undefined);
      return reply;
    },
    swapFailed() {
      if (prepare?.phase !== "restarting") return;
      prepare = { ...prepare, restart: undefined, error: "프로세스 교체 실패 · 기존 버전으로 계속 실행 중입니다" };
      watch.forget();
    },
    async close() {
      closed = true;
      withdrawn.resolve();
      restartIntent += 1;
      if (prepare?.restart?.when === "now") return;
      if (candidate) await discard(candidate.root, candidate.job.id);
      if (prepare?.restart || candidate || applying) await changeMarker();
    },
  };
}
