// The update chip in words: which channel this tree follows, how far behind it is, what the three versions are, what an
// update would need afterwards, and what pressing its buttons does now. Plain values, no DOM, so a test reads them
// without a browser.

import { ago } from "./time.ts";
import type { UpdateInfo, UpdatePrepareInfo, UpdateVersionInfo } from "./types.ts";

/**
 * What the chip is chiefly saying. A prepared update outranks everything, because it is waiting on the person; then a
 * process running older code than the disk (a restart, not an update); then the two debts an update settles; then the
 * comparison. `unknown` is the honest state when nothing could be compared with the channel, and `release` is the same
 * honesty for an installation whose published release could not be read.
 */
type UpdateChipState = "current" | "behind" | "install" | "build" | "restart" | "prepared" | "preparing" | "failed" | "release" | "unknown";

/** The one word each state sorts under, and the words of the three versions. */
export interface UpdateChip {
  readonly state: UpdateChipState;
  /** The few words in the header. */
  readonly label: string;
  /** Whether the chip takes the warning colour: something differs from the channel, or nothing could be compared. */
  readonly attention: boolean;
  /** The one line over the popover's lists. */
  readonly heading: string;
  /** The channel this tree follows, in words: `dev · origin/dev` or `main · 게시된 릴리스`. */
  readonly channel: string;
  /** What the channel holds, what is here, and what this process runs, each in its own line. */
  readonly versions: readonly string[];
  /** `CHANGELOG.md`'s `UNRELEASED` bullets the range gained: what a person gets, in its own words. */
  readonly notes: readonly string[];
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  /** What applying an update needs, in the order it is done. */
  readonly needs: readonly string[];
  /** What this tree owes whatever the channel says: an install or a page build the last pull left behind. */
  readonly owed: readonly string[];
  /** What the update this process ran did, and the restart it waits for. */
  readonly prepare?: { readonly phase: UpdatePrepareInfo["phase"]; readonly lines: readonly string[] };
  /** Why an update cannot run here now, when it cannot. */
  readonly block?: string;
  /** The fetch's own words, when origin was not reached: the counts are then the last fetch's. */
  readonly warning?: string;
  /** When origin was last reached, and when this count was taken. */
  readonly checked: string;
  /** What the popover offers: one press each, so nothing runs without a person choosing it. */
  readonly actions: {
    readonly apply: boolean;
    readonly restartNow: boolean;
    readonly restartAfterWork: boolean;
    readonly cancel: boolean;
  };
}

const NEEDS: Readonly<Record<string, string>> = {
  deps: "pnpm install --frozen-lockfile: pnpm-lock.yaml, pnpm-workspace.yaml 또는 package.json이 바뀌었습니다",
  console: "콘솔 빌드: packages/console이 바뀌었습니다",
  restart: "프로세스 재시작: core, host, extension이 바뀌었습니다",
};

const DONE: Readonly<Record<string, string>> = {
  deps: "pnpm install --frozen-lockfile",
  console: "콘솔 빌드",
  restart: "새 프로세스",
};

const PROBLEMS: Readonly<Record<string, string>> = {
  detached: "브랜치에 있지 않아 origin과 비교하지 않았습니다",
  // An older host named the missing counterpart of the current branch; a newer one names the channel it follows.
  "no-upstream": "이 브랜치의 짝이 origin에 없어 비교하지 않았습니다",
  "no-channel": "대상 채널의 원격 브랜치가 없어 비교하지 않았습니다",
  "git-failed": "git을 읽지 못해 origin과 비교하지 않았습니다",
};

const BLOCKS: Readonly<Record<string, string>> = {
  detached: "브랜치에 있지 않은 checkout이라 업데이트할 수 없습니다",
  "other-branch": "이 checkout은 대상 채널의 브랜치가 아니어서 업데이트하지 않습니다",
  dirty: "커밋하지 않은 변경이 있어 업데이트할 수 없습니다. 커밋하거나 정리한 뒤 다시 시도하세요",
  diverged: "이 checkout에만 있는 커밋이 있어 fast-forward가 아닙니다",
  "no-channel": "대상 채널의 원격 브랜치가 없습니다",
  "git-failed": "git을 읽지 못해 업데이트할 수 없습니다",
};

/** How long a requested restart may take before the chip says the process did not come back on its own. */
const RESTART_SLOW_MS = 90_000;

const short = (commit: string | undefined): string => (commit === undefined ? "" : commit.slice(0, 7));

/** One version as a person reads it: the tag or the package version, with the commit it was built from beside it. */
function versionWords(version: UpdateVersionInfo | undefined): string | undefined {
  if (version === undefined) return undefined;
  const named = version.tag ?? (version.version === undefined ? undefined : `v${version.version}`);
  const commit = short(version.commit);
  if (named === undefined) return commit === "" ? undefined : commit;
  return commit === "" ? named : `${named} (${commit})`;
}

/** `v0.4.3` versus `v0.4.5`: a release installation compares tags, since it has no commit range to count. */
function tagNewer(remote: string | undefined, local: string | undefined): boolean {
  if (remote === undefined || local === undefined) return false;
  const parts = (tag: string): bigint[] => tag.replace(/^v/, "").split(".").map((part) => BigInt(part.replace(/\D/g, "") || 0));
  const [next, here] = [parts(remote), parts(local)];
  for (let at = 0; at < 3; at += 1) {
    const [a, b] = [next[at] ?? 0n, here[at] ?? 0n];
    if (a !== b) return a > b;
  }
  return false;
}

function headingOf(info: UpdateInfo): string {
  const here = info.branch ?? info.channel;
  const remote = `origin/${info.channel}`;
  if (info.kind === "release") {
    const installed = versionWords(info.versions.installed) ?? "설치된 릴리스를 읽지 못했습니다";
    const newest = info.versions.newest;
    if (newest === undefined) return `${installed} 릴리스입니다. 게시된 릴리스를 확인하지 못했습니다 (pivot check)`;
    return tagNewer(newest.tag, info.versions.installed?.tag)
      ? `${installed} 릴리스이고 main 채널에 ${versionWords(newest)}가 게시되어 있습니다`
      : `${installed} 릴리스가 main 채널의 최신입니다`;
  }
  if (info.problem !== undefined) return PROBLEMS[info.problem] ?? "origin과 비교하지 않았습니다";
  if (info.behind === 0) {
    if (info.fetchError !== undefined) return "origin에 닿지 못해 마지막으로 가져온 상태 그대로입니다";
    return info.ahead === 0 ? `${here}는 ${remote}와 같습니다` : `${here}에 ${remote}가 모르는 커밋이 ${info.ahead}개 있습니다`;
  }
  const behind = `${here}가 ${remote}보다 ${info.behind}개 커밋 뒤입니다`;
  return info.ahead === 0 ? behind : `${behind}. 이 checkout에만 있는 커밋이 ${info.ahead}개라 fast-forward가 아닙니다`;
}

/** The three lines a person reads to tell what the channel has, what is here, and what runs now. */
function versionsOf(info: UpdateInfo): readonly string[] {
  const remote = versionWords(info.versions.newest);
  const local = versionWords(info.versions.installed);
  const running = versionWords(info.versions.running);
  return [
    ...(remote === undefined ? [] : [info.kind === "release" ? `게시된 릴리스 ${remote}` : `원격 최신 ${remote} (origin/${info.channel})`]),
    ...(local === undefined ? [] : [info.kind === "release" ? `설치됨 ${local}` : `이 checkout ${local}`]),
    ...(running === undefined ? [] : [`실행 중 ${running}`]),
  ];
}

function prepareOf(info: UpdateInfo, now: number): UpdateChip["prepare"] {
  const prepare = info.prepare;
  if (prepare === undefined || prepare.phase === "idle") return undefined;
  const range = prepare.from === undefined || prepare.to === undefined ? "" : ` ${short(prepare.from)}..${short(prepare.to)}`;
  const did = prepare.did.map((need) => DONE[need] ?? need);
  if (prepare.phase === "preparing") return { phase: prepare.phase, lines: ["동기화, 의존성 설치, 콘솔 빌드를 진행하고 있습니다"] };
  if (prepare.phase === "restarting") {
    const asked = prepare.restart;
    if (asked === undefined) return { phase: prepare.phase, lines: [prepare.error ?? "재시작을 기다리고 있습니다"] };
    return {
      phase: prepare.phase,
      lines: [
        asked.when === "after-work" ? `작업이 끝나면 재시작합니다${asked.waiting === undefined ? "" : ` (${asked.waiting})`}` : "재시작을 요청했습니다",
        ...(now - asked.requestedAt > RESTART_SLOW_MS ? ["프로세스가 아직 바뀌지 않았습니다. 로그를 확인하거나 다시 시도하세요"] : []),
      ],
    };
  }
  if (prepare.phase === "failed") return { phase: prepare.phase, lines: [`업데이트가 실패했습니다: ${prepare.error ?? "이유를 읽지 못했습니다"}`, ...(did.length === 0 ? [] : [`이미 끝난 단계: ${did.join(", ")}`])] };
  const lines = [range === "" ? "새 코드를 준비했습니다" : `새 코드를 준비했습니다:${range}`, ...(did.length === 0 ? [] : [`한 일: ${did.join(", ")}`])];
  const restart = prepare.restart;
  if (restart === undefined) return { phase: prepare.phase, lines: prepare.error ? [...lines, prepare.error] : lines };
  if (restart.when === "after-work") {
    return { phase: prepare.phase, lines: [...lines, `작업이 끝나면 재시작합니다${restart.waiting === undefined ? "" : ` (${restart.waiting})`}`] };
  }
  if (now - restart.requestedAt > RESTART_SLOW_MS) {
    return { phase: prepare.phase, lines: [...lines, "재시작을 요청했지만 프로세스가 아직 바뀌지 않았습니다. 로그를 확인하거나 다시 시도하세요"] };
  }
  return { phase: prepare.phase, lines: [...lines, "재시작을 요청했습니다"] };
}

/**
 * The chip for one state. A prepared update first, then a process older than the disk, then the two debts, then the
 * comparison: each names the one thing a person should do, and the actions say what pressing each button would run.
 */
export function updateChip(info: UpdateInfo, now: number): UpdateChip {
  // A release installation compares through the published set alone: without it nothing was read, and "최신" would be a
  // guess dressed as a result.
  const comparing =
    info.problem === undefined && (info.fetchError === undefined || info.behind > 0) && (info.kind !== "release" || info.versions.newest !== undefined);
  const prepare = prepareOf(info, now);
  const newerRelease = tagNewer(info.versions.newest?.tag, info.versions.installed?.tag);
  // A restart is already on its way when a prepared update or a bare restart carries one.
  const pending = prepare?.phase === "prepared" || prepare?.phase === "restarting";
  const restartAsked = info.prepare?.restart !== undefined;
  // A restart is what a prepared update needs, and what code on disk the process never loaded needs: never an update
  // whose own install failed, which the gate would refuse and which the person should retry instead.
  const restartWanted = pending || (info.restartNeeded && prepare?.phase !== "failed");
  const state: UpdateChipState =
    prepare?.phase === "failed"
      ? "failed"
      : prepare?.phase === "preparing"
        ? "preparing"
        : prepare?.phase === "prepared"
          ? "prepared"
          : restartWanted
            ? "restart"
            : info.installOwed
              ? "install"
              : info.buildOwed
                ? "build"
                : !comparing
                  ? "unknown"
                  : info.kind === "release"
                    ? "release"
                    : info.behind > 0
                      ? "behind"
                      : "current";
  const owed = info.behind > 0 ? ` · ${info.behind}개 뒤` : "";
  const label =
    state === "failed"
      ? "업데이트 실패"
      : state === "preparing"
        ? "업데이트 중"
        : state === "prepared"
          ? `업데이트 준비됨${owed}`
          : state === "restart"
            ? restartAsked
              ? "재시작 요청됨"
              : `재시작 필요${owed}`
            : state === "install"
              ? `설치 필요${owed}`
              : state === "build"
                ? `빌드 필요${owed}`
                : state === "release"
                  ? newerRelease
                    ? "새 릴리스"
                    : "최신"
                  : state === "unknown"
                    ? "확인 못 함"
                    : state === "behind"
                      ? `새 커밋 ${info.behind}개`
                      : "최신";
  const fetched = info.fetchedAt === undefined ? "origin에서 가져온 적이 없습니다" : `origin은 ${ago(info.fetchedAt, now)} 가져왔습니다`;
  // One press is offered only where it would do something: an update that would find nothing is not a button.
  const wantsWork = info.behind > 0 || info.installOwed || info.buildOwed;
  const canApply = state !== "preparing" && !pending && info.kind === "checkout" && info.block === undefined && info.problem === undefined && (wantsWork || state === "failed");
  return {
    state,
    label,
    attention: state !== "current",
    heading: headingOf(info),
    channel: info.kind === "release" ? "main · 게시된 릴리스" : info.kind === "checkout" ? `${info.channel} · origin/${info.channel}` : `${info.channel} · 확인 안 함`,
    versions: versionsOf(info),
    notes: info.notes,
    commits: info.commits,
    needs: info.needs.map((need) => NEEDS[need] ?? need),
    owed: [
      ...(info.restartNeeded ? [`실행 중인 코드가 checkout보다 오래됐습니다: 재시작하면 ${versionWords(info.versions.installed) ?? "이 checkout"}을 실행합니다`] : []),
      ...(info.installOwed ? ["설치가 필요합니다: pnpm-lock.yaml로 설치된 상태가 아닙니다"] : []),
      ...(info.buildOwed ? ["콘솔 빌드가 필요합니다: dist가 packages/console의 소스보다 오래됐습니다"] : []),
    ],
    ...(prepare === undefined ? {} : { prepare }),
    ...(info.block === undefined ? {} : { block: BLOCKS[info.block] ?? "지금은 업데이트할 수 없습니다" }),
    ...(info.fetchError === undefined
      ? {}
      : { warning: info.kind === "release" ? `게시된 릴리스를 읽지 못했습니다: ${info.fetchError}` : `origin을 가져오지 못했습니다: ${info.fetchError}` }),
    checked: [info.kind === "checkout" ? fetched : "", info.checkedAt ? `${ago(info.checkedAt, now)} 확인` : ""].filter((part) => part !== "").join(" · "),
    actions: {
      // A release installation's press runs `pivot update`, which is the only safe path onto a published release.
      apply: info.kind === "release" ? newerRelease && state !== "preparing" : canApply,
      restartNow: restartWanted && !restartAsked,
      restartAfterWork: restartWanted && !restartAsked,
      cancel: pending || restartAsked,
    },
  };
}
