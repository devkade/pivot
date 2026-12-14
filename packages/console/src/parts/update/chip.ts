// The update chip in words: which channel this tree follows, how far behind it is, what the three versions are, what an
// update would need afterwards, and what pressing its buttons does now. Plain values, no DOM, so a test reads them
// without a browser.

import { ago } from "../../state/time.ts";
import type { UpdateInfo, UpdatePrepareInfo, UpdateVersionInfo } from "../../state/types.ts";

/**
 * What the chip is chiefly saying. A prepared update outranks everything, because it is waiting on the person; then a
 * process running older code than the disk (a restart, not an update); then the two debts an update settles; then the
 * comparison. `unknown` is the honest state when nothing could be compared with the channel, and `release` is the same
 * honesty for an installation whose published release could not be read.
 */
type UpdateChipState = "current" | "behind" | "install" | "build" | "restart" | "changed" | "prepared" | "preparing" | "failed" | "release" | "unknown";

/** The one word each state sorts under, and the words of the three versions. */
export interface UpdateChip {
  readonly release?: boolean;
  readonly dev?: boolean;
  readonly check?: boolean;
  readonly progress?: readonly string[];
  readonly cancelId?: string;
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
  unknown: "자동으로 처리할 수 없는 경로가 변경됐습니다. 변경 사항을 확인하고 수동으로 업데이트하세요",
  install: "의존성 설치가 필요합니다. checkout에서 pnpm install --frozen-lockfile을 실행하세요",
  "not-tracking": "현재 브랜치가 origin/dev를 추적하지 않습니다",
  schema: "단방향 DB 변경은 열린 Ticket이 없을 때 백업과 별도 동의가 필요합니다",
  supervisor: "서비스의 supervisor를 별도로 재시작하세요",
  protocol: "프로토콜 변경은 서비스 재시작이 필요합니다",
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
      ? `main 채널에 ${versionWords(newest)}가 게시되어 있습니다.${info.releaseBlocked || !newest.pin ? "" : " 적용하면 LaunchAgent 서비스와 supervisor가 재시작됩니다."}`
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

function prepareOf(info: UpdateInfo, state: UpdateChipState, now: number): UpdateChip["prepare"] {
  const prepare = info.prepare;
  if (prepare === undefined || prepare.phase === "idle") return undefined;
  if (prepare.phase === "failed") {
    const did = prepare.did.map((need) => DONE[need] ?? need);
    return { phase: prepare.phase, lines: [`업데이트가 실패했습니다: ${prepare.error ?? "이유를 읽지 못했습니다"}`, ...(did.length === 0 ? [] : [`이미 끝난 단계: ${did.join(", ")}`])] };
  }
  if (prepare.phase === "preparing" && info.kind === "release") return { phase: prepare.phase, lines: ["게시된 릴리스를 검증하고 서비스를 전환하고 있습니다"] };
  if (prepare.phase === "preparing") return { phase: prepare.phase, lines: ["동기화, 의존성 설치, 콘솔 빌드를 진행하고 있습니다"] };
  const asked = prepare.restart;
  if (asked !== undefined) {
    return {
      phase: prepare.phase,
      lines: [
        asked.when === "after-work" ? `작업이 끝나면 재시작합니다${asked.waiting === undefined ? "" : ` (${asked.waiting})`}` : "재시작을 요청했습니다",
        ...(asked.when === "now" && now - asked.requestedAt > RESTART_SLOW_MS ? ["프로세스가 아직 바뀌지 않았습니다. 로그를 확인하거나 다시 시도하세요"] : []),
      ],
    };
  }
  if (prepare.phase === "restarting") return { phase: prepare.phase, lines: [prepare.error ?? "재시작을 기다리고 있습니다"] };
  if (state !== "prepared") return prepare.error ? { phase: prepare.phase, lines: [prepare.error] } : undefined;
  return { phase: prepare.phase, lines: [...(prepare.error ? [prepare.error] : []), "적용하면 Pivot이 재시작됩니다. 지금 적용하면 Main이 작성 중인 답변이 중단됩니다."] };
}

/** What a held update says: the block's words, then the block and the paths that gave it when the planner named them. */
function heldWords(info: UpdateInfo): string {
  const words = BLOCKS[info.block ?? ""] ?? PROBLEMS[info.problem ?? ""] ?? "업데이트를 확인할 수 없습니다";
  const held = info.planHolds?.find((hold) => hold.block === info.block)?.paths ?? [];
  return held.length === 0 ? words : `${words} (${info.block}: ${held.join(", ")})`;
}

function stateOf(info: UpdateInfo): UpdateChipState {
  const target = info.prepare;
  if (target?.phase === "failed" || target?.phase === "preparing") return target.phase;
  if (target?.phase === "restarting") return "restart";
  if (target?.phase === "prepared") {
    const installed = info.versions.installed?.commit;
    if (target.channel !== info.channel || info.block === "dirty" || info.block === "other-branch" || info.block === "detached") return "changed";
    if (!installed) return "unknown";
    const isolated = target.from === installed && target.to === info.versions.newest?.commit && !info.block && !info.problem;
    if (target.to !== undefined && target.to !== installed && !isolated) return "changed";
    // Preparation builds in isolation. The live dist can still be old until the chosen restart.
    if (!info.installOwed && (!info.buildOwed || (target.to && target.did.includes("console")))) return "prepared";
  }
  if (info.installOwed) return "install";
  if (info.buildOwed) return "build";
  if (info.restartNeeded) return "restart";
  if (info.problem !== undefined || (info.fetchError !== undefined && !info.behind)) return "unknown";
  if (info.kind === "release") return info.versions.newest === undefined ? "unknown" : "release";
  return info.behind > 0 ? "behind" : "current";
}

/** Describe the next update decision and offer only actions that apply to the current checkout. */
export function updateChip(info: UpdateInfo, now: number): UpdateChip {
  const dev = info.devUpdate === 2 && info.kind === "checkout" && info.channel === "dev";
  const request = dev ? info.request : undefined;
  const stages: Record<string, string> = {
    checking: "검사 중", installing: "설치 중", building: "화면 빌드 중", waiting: "저장 및 전달 대기 중",
    handover: "인계 중", verifying: "정상 작동 확인 중", complete: "서버 업데이트 완료", failed: "업데이트 실패", canceled: "적용 연기됨",
  };
  const active = request && !["complete", "failed", "canceled"].includes(request.stage);
  const cancelable = request && ["checking", "installing", "building", "waiting"].includes(request.stage);
  if (dev) {
    const { installed, newest, running } = info.versions;
    const restart = info.prepare?.phase === "restarting" ? info.prepare : undefined;
    const working = active || !!restart?.restart || info.prepare?.phase === "preparing";
    const blocked = !!info.block || !!info.problem;
    const update = info.behind > 0 || (!info.activeInstalled && info.installOwed) || info.buildOwed || info.prepare?.phase === "prepared";
    const disk = info.restartNeeded && !update;
    const failed = !working && !blocked && ((disk && restart?.error) || (update && request?.stage === "failed" && request.target === newest?.commit));
    const state = working ? "preparing" : failed ? "failed" : blocked ? "unknown" : disk ? "restart" : update ? "behind" : "current";
    const labels = { preparing: "동기화 중", failed: "동기화 실패", unknown: "확인 필요", restart: "재시작 필요", behind: "동기화 필요", current: "최신" };
    const label = active ? stages[request.stage] ?? labels[state] : labels[state];
    const target = short(active ? request.target : disk ? installed?.commit : newest?.commit);
    const canSync = !working && !blocked && !!installed?.commit && !!newest?.commit;
    return {
      dev, state, label, attention: state !== "current", channel: "dev · origin/dev",
      heading: working ? `${target} · ${label}` : failed ? (disk ? restart?.error : request?.failure?.recovery) ?? "기존 버전으로 계속 실행 중입니다" :
        blocked ? heldWords(info) :
        disk ? "재시작하면 현재 checkout을 실행합니다" : update ? `${target} 동기화 후 필요한 경우 자동으로 재시작합니다` : "동기화 완료",
      versions: [`실행 중 ${short(running?.commit) || "미확인"}`, ...(state !== "current" && target ? [`대상 ${target}`] : [])],
      ...(active && request.waiting && { progress: [request.waiting] }),
      ...(cancelable && { cancelId: request.requestId }),
      notes: working ? [] : info.notes, commits: working ? [] : info.commits, needs: [], owed: [], checked: "",
      check: !working && !update && !disk,
      actions: { apply: canSync && update, restartNow: canSync && disk, restartAfterWork: false, cancel: !!cancelable },
    };
  }
  const result = info.releaseResult;
  const state = result?.stage === "failed" ? "failed" : stateOf(info);
  const prepare = prepareOf(info, state, now);
  const newerRelease = tagNewer(info.versions.newest?.tag, info.versions.installed?.tag);
  const restartAsked = info.prepare?.restart !== undefined;
  const pending = info.prepare?.phase === "prepared" || info.prepare?.phase === "restarting";
  const restartWanted = state === "prepared" || state === "restart";
  const owed = info.behind > 0 ? ` · ${info.behind}개 뒤` : "";
  const labels: Record<UpdateChipState, string> = {
    changed: "적용 대상 변경",
    failed: "업데이트 실패",
    preparing: "업데이트 중",
    prepared: restartAsked ? "재시작 요청됨" : info.prepare?.error ? "재시작 실패" : `업데이트 준비됨${owed}`,
    restart: restartAsked ? "재시작 요청됨" : `재시작 필요${owed}`,
    install: `설치 필요${owed}`,
    build: `빌드 필요${owed}`,
    release: newerRelease ? "새 릴리스" : "최신",
    unknown: "확인 못 함",
    behind: `새 커밋 ${info.behind}개`,
    current: "최신",
  };
  const fetched = info.fetchedAt === undefined ? "origin에서 가져온 적이 없습니다" : `origin은 ${ago(info.fetchedAt, now)} 가져왔습니다`;
  // One press is offered only where it would do something: an update that would find nothing is not a button.
  const wantsWork = info.behind > 0 || info.installOwed || info.buildOwed;
  const canApply =
    info.kind === "checkout" && info.block === undefined && info.problem === undefined &&
    state !== "preparing" && !restartAsked && state !== "prepared" && info.prepare?.phase !== "restarting" && (wantsWork || state === "failed");
  let heading = headingOf(info);
  if (state === "changed") heading = "준비 후 적용 대상이 바뀌었습니다";
  if (state === "unknown" && pending) heading = "준비한 버전과 현재 적용 대상을 비교할 수 없습니다";
  if (state === "prepared" && !restartAsked && !info.prepare?.error) heading = "준비 완료 · 적용하면 새 화면으로 전환됩니다";
  return {
    state,
    ...(info.kind === "release" && { release: true, progress: [
      ...(result ? [`${result.tag ?? "릴리스"} · ${result.stage === "complete" ? "업데이트 완료" : result.stage === "running" ? "업데이트 중" : "업데이트 실패"}`, ...(result.detail ? [result.detail] : [])] : []),
      ...(info.releaseBlocked ? [info.releaseBlocked] : newerRelease && !info.versions.newest?.pin ? ["이 Host에서는 릴리스를 고정할 수 없습니다. 터미널에서 pivot update를 사용하세요."] : newerRelease ? ["화면과 확장을 따로 적용해도 안전한지 확인할 수 없어 전체 설치를 전환합니다. 진행 중인 작업이 중단될 수 있습니다.", "단방향 DB 변경은 열린 Ticket이 없어야 하며 터미널에서 별도로 동의해야 합니다."] : []),
    ] }),
    label: labels[state],
    attention: state !== "current",
    heading,
    channel: info.kind === "release" ? "main · 게시된 릴리스" : info.kind === "checkout" ? `${info.channel} · origin/${info.channel}` : `${info.channel} · 확인 안 함`,
    versions: versionsOf(info),
    notes: info.notes,
    commits: info.commits,
    needs: state === "prepared" && !info.behind ? [] : info.needs.map((need) => NEEDS[need] ?? need),
    owed: state === "prepared" ? [] : [
      ...(info.restartNeeded && restartWanted && !restartAsked ? [`실행 중인 코드가 checkout보다 오래됐습니다: 재시작하면 ${versionWords(info.versions.installed) ?? "이 checkout"}을 실행합니다`] : []),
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
      apply: info.kind === "release" ? newerRelease && !!info.versions.newest?.pin && !info.releaseBlocked && !info.restartNeeded && state !== "preparing" : canApply,
      restartNow: restartWanted && !restartAsked,
      restartAfterWork: restartWanted && !restartAsked,
      cancel: (pending || restartAsked) && info.prepare?.restart?.when !== "now",
    },
  };
}
