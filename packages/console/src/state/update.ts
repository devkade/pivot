// The update chip in words: how far this checkout is behind its origin, what an update would need afterwards, and what
// the checkout already owes. Plain values, no DOM, so a test reads them without a browser.

import { ago } from "./time.ts";
import type { UpdateInfo } from "./types.ts";

/**
 * What the chip is chiefly saying. `install` and `build` come first: they cost a person a step before anything works.
 * `unknown` is the honest state when nothing could be compared with origin - a detached checkout, a branch with no
 * counterpart, git that failed, or a fetch that never reached it - so "최신" is never claimed on a guess.
 * `release` is the same honesty for an installed release: it compares nothing at all, so the chip names the release
 * rather than borrowing the checkout's "최신" (#409).
 */
type UpdateChipState = "current" | "behind" | "install" | "build" | "release" | "unknown";

interface UpdateChip {
  readonly state: UpdateChipState;
  /** The few words in the header. */
  readonly label: string;
  /** Whether the chip takes the warning colour: something differs from origin, or nothing could be compared. */
  readonly attention: boolean;
  /** The one line over the popover's lists. */
  readonly heading: string;
  /** `CHANGELOG.md`'s `## Unreleased` bullets the range gained: what a person gets, in its own words. */
  readonly notes: readonly string[];
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  /** What applying an update needs, in the order it is done. */
  readonly needs: readonly string[];
  /** What this checkout owes whatever origin says: an install or a page build the last pull left behind. */
  readonly owed: readonly string[];
  /** The fetch's own words, when origin was not reached: the counts are then the last fetch's. */
  readonly warning?: string;
  /** When origin was last reached, and when this count was taken. */
  readonly checked: string;
}

const NEEDS: Readonly<Record<string, string>> = {
  deps: "pnpm install --frozen-lockfile: pnpm-lock.yaml, pnpm-workspace.yaml 또는 package.json이 바뀌었습니다",
  console: "콘솔 빌드: packages/console이 바뀌었습니다",
  restart: "프로세스 재시작: core, host, extension이 바뀌었습니다",
};

const PROBLEMS: Readonly<Record<string, string>> = {
  detached: "브랜치에 있지 않아 origin과 비교하지 않았습니다",
  "no-upstream": "이 브랜치의 짝이 origin에 없어 비교하지 않았습니다",
  "git-failed": "git을 읽지 못해 origin과 비교하지 않았습니다",
};

function headingOf(info: UpdateInfo): string {
  if (info.kind === "release") return "설치된 릴리스입니다. `pivot check`가 새 릴리스를 확인합니다";
  if (info.problem !== undefined) return PROBLEMS[info.problem] ?? "origin과 비교하지 않았습니다";
  const remote = `origin/${info.branch ?? ""}`;
  if (info.behind === 0) {
    if (info.fetchError !== undefined) return "origin에 닿지 못해 마지막으로 가져온 상태 그대로입니다";
    return info.ahead === 0 ? `${info.branch}는 ${remote}와 같습니다` : `${info.branch}에 ${remote}가 모르는 커밋이 ${info.ahead}개 있습니다`;
  }
  const behind = `${info.branch}가 ${remote}보다 ${info.behind}개 커밋 뒤입니다`;
  return info.ahead === 0 ? behind : `${behind}. 이 checkout에만 있는 커밋이 ${info.ahead}개라 fast-forward가 아닙니다`;
}

/**
 * The chip for one state: `install` before `build` before `unknown` before `behind` before `current`, since a checkout
 * that owes an install says so before it counts what it is behind; the count stays on the label so it is never hidden.
 */
export function updateChip(info: UpdateInfo, now: number): UpdateChip {
  const comparing = info.problem === undefined && (info.fetchError === undefined || info.behind > 0);
  const state: UpdateChipState = info.installOwed
    ? "install"
    : info.buildOwed
      ? "build"
      : info.kind === "release"
        ? "release"
        : !comparing
          ? "unknown"
          : info.behind > 0
            ? "behind"
            : "current";
  const owed = info.behind > 0 ? ` · ${info.behind}개 뒤` : "";
  const label =
    state === "install" ? `설치 필요${owed}` : state === "build" ? `빌드 필요${owed}` : state === "release" ? "릴리스 · 확인 안 함" : state === "unknown" ? "확인 못 함" : state === "behind" ? `새 커밋 ${info.behind}개` : "최신";
  const fetched = info.fetchedAt === undefined ? "origin에서 가져온 적이 없습니다" : `origin은 ${ago(info.fetchedAt, now)} 가져왔습니다`;
  return {
    state,
    label,
    attention: state !== "current",
    heading: headingOf(info),
    notes: info.notes,
    commits: info.commits,
    needs: info.needs.map((need) => NEEDS[need] ?? need),
    owed: [
      ...(info.installOwed ? ["설치가 필요합니다: pnpm-lock.yaml로 설치된 상태가 아닙니다"] : []),
      ...(info.buildOwed ? ["콘솔 빌드가 필요합니다: dist가 packages/console의 소스보다 오래됐습니다"] : []),
    ],
    ...(info.fetchError === undefined ? {} : { warning: `origin을 가져오지 못했습니다: ${info.fetchError}` }),
    checked: [info.kind === "checkout" ? fetched : "", info.checkedAt ? `${ago(info.checkedAt, now)} 확인` : ""].filter((part) => part !== "").join(" · "),
  };
}
