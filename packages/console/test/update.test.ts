// The update chip's words: which state it says, what its label carries, and what the popover lists, for each stand a
// checkout can be in against its origin.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement } from "react";
import type * as HeaderModule from "../src/parts/header.tsx";
import type { UpdateInfo } from "../src/state/types.ts";
import { updateChip } from "../src/state/update.ts";
import { closeLoader, draw, load, only, tagged, walk } from "./tree.ts";

const header = await load<typeof HeaderModule>("parts/header.tsx");
after(closeLoader);

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  kind: "checkout",
  branch: "dev",
  behind: 0,
  ahead: 0,
  commits: [],
  notes: [],
  needs: [],
  installOwed: false,
  buildOwed: false,
  fetchedAt: NOW - 20 * MINUTE,
  checkedAt: NOW - 2 * MINUTE,
  ...over,
});

test("the notes list is headed for what it holds, not for when a bullet landed", () => {
  // The host reads the added bullets of the whole incoming `CHANGELOG.md` diff, so a note may already sit under a
  // released version (#564). One heading is true of a released bullet and an unreleased one alike, and the popover
  // never claims a bullet is unreleased.
  for (const notes of [["0.4.1에 릴리스된 변경"], ["아직 릴리스되지 않은 변경"], ["둘 다: 릴리스된 것", "아직 아닌 것"]]) {
    const chip = updateChip(info({ behind: 2, notes }), NOW);
    const root = draw(createElement(header.UpdatePopover, { chip }));
    const section = only(root, "update-notes");
    assert.equal(section.children[0]?.tagName, "span");
    assert.equal(section.children[0]?.textContent, "변경 사항", `${JSON.stringify(notes)}: the heading says what the list holds`);
    assert.deepEqual(
      walk(section)
        .filter((node) => node.tagName === "li")
        .map((node) => node.textContent),
      notes,
      "every bullet is listed, in the changelog's own words",
    );
    assert.doesNotMatch(root.textContent, /Unreleased/, "no bullet is claimed to be unreleased");
  }
});

test("a checkout with no notes draws no notes list at all", () => {
  const root = draw(createElement(header.UpdatePopover, { chip: updateChip(info({ behind: 1 }), NOW) }));
  assert.deepEqual(tagged(root, "update-notes"), [], "an empty section is not drawn");
});

test("a checkout that matches its origin says it is current, in the quiet colour", () => {
  const chip = updateChip(info(), NOW);
  assert.equal(chip.state, "current");
  assert.equal(chip.label, "최신");
  assert.equal(chip.attention, false, "nothing differs, so nothing warns");
  assert.equal(chip.heading, "dev는 origin/dev와 같습니다");
  assert.equal(chip.checked, "origin은 20분 전 가져왔습니다 · 2분 전 확인", "how fresh the count is, and when origin was last reached");
});

test("commits behind are counted on the chip, and the newest five are listed under it", () => {
  const commits = [{ sha: "abc1234", subject: "fix(core): 하나" }, { sha: "def5678", subject: "feat: 둘" }];
  const chip = updateChip(info({ behind: 7, commits, notes: ["새 항목"] }), NOW);
  assert.equal(chip.state, "behind");
  assert.equal(chip.label, "새 커밋 7개");
  assert.equal(chip.attention, true);
  assert.equal(chip.heading, "dev가 origin/dev보다 7개 커밋 뒤입니다");
  assert.deepEqual(chip.commits, commits);
  assert.deepEqual(chip.notes, ["새 항목"], "what a person gets, in the changelog's own words");
});

test("an install owed outranks the build and the count, and the count stays on the label so it is never hidden", () => {
  const install = updateChip(info({ behind: 3, installOwed: true, buildOwed: true }), NOW);
  assert.equal(install.state, "install");
  assert.equal(install.label, "설치 필요 · 3개 뒤");
  assert.deepEqual(install.owed, [
    "설치가 필요합니다: pnpm-lock.yaml로 설치된 상태가 아닙니다",
    "콘솔 빌드가 필요합니다: dist가 packages/console의 소스보다 오래됐습니다",
  ]);

  const build = updateChip(info({ behind: 3, buildOwed: true }), NOW);
  assert.equal(build.state, "build");
  assert.equal(build.label, "빌드 필요 · 3개 뒤");

  const alone = updateChip(info({ installOwed: true }), NOW);
  assert.equal(alone.label, "설치 필요", "nothing behind: no count to carry");
  assert.equal(alone.heading, "dev는 origin/dev와 같습니다", "the debt is this checkout's, whatever origin says");
});

test("what an update would need is one line each, in the order it is done", () => {
  const chip = updateChip(info({ behind: 2, needs: ["deps", "console", "restart"] }), NOW);
  assert.deepEqual(chip.needs, [
    "pnpm install --frozen-lockfile: pnpm-lock.yaml, pnpm-workspace.yaml 또는 package.json이 바뀌었습니다",
    "콘솔 빌드: packages/console이 바뀌었습니다",
    "프로세스 재시작: core, host, extension이 바뀌었습니다",
  ]);
  assert.deepEqual(updateChip(info({ needs: ["a-need-from-a-newer-host"] }), NOW).needs, ["a-need-from-a-newer-host"], "an unknown need is said, not dropped");
});

test("commits only here make the heading say it is not a fast-forward", () => {
  const chip = updateChip(info({ behind: 2, ahead: 1 }), NOW);
  assert.match(chip.heading, /2개 커밋 뒤입니다\. 이 checkout에만 있는 커밋이 1개라 fast-forward가 아닙니다/);
  assert.equal(updateChip(info({ ahead: 4 }), NOW).heading, "dev에 origin/dev가 모르는 커밋이 4개 있습니다");
});

test("a release, a detached checkout and a branch with no counterpart each say why nothing is compared", () => {
  const release = updateChip(info({ kind: "release" }), NOW);
  assert.equal(release.heading, "설치된 릴리스입니다. `pivot check`가 새 릴리스를 확인합니다");
  assert.equal(release.checked, "2분 전 확인", "a release has no fetch of its own to report");
  assert.equal(release.state, "release", "an installed release is its own stand, not a checkout that matches its origin");
  assert.equal(release.label, "릴리스 · 확인 안 함", "the chip names the release and says nothing compared it");
  assert.equal(release.attention, true, "an unchecked release is not drawn as the quiet 최신");
  for (const [problem, heading] of [
    ["detached", "브랜치에 있지 않아 origin과 비교하지 않았습니다"],
    ["no-upstream", "이 브랜치의 짝이 origin에 없어 비교하지 않았습니다"],
    ["git-failed", "git을 읽지 못해 origin과 비교하지 않았습니다"],
  ] as const) {
    const chip = updateChip(info({ branch: "work", problem }), NOW);
    assert.equal(chip.heading, heading);
    assert.equal(chip.state, "unknown", "nothing was compared, so the chip does not claim the checkout is current");
    assert.equal(chip.label, "확인 못 함");
    assert.equal(chip.attention, true);
  }
});

test("a fetch that did not reach origin says so, and keeps the count it did read", () => {
  const chip = updateChip(info({ behind: 2, fetchError: "fatal: could not read from remote repository" }), NOW);
  assert.equal(chip.state, "behind", "commits it did read are still news");
  assert.equal(chip.label, "새 커밋 2개");
  assert.match(chip.warning ?? "", /^origin을 가져오지 못했습니다: fatal: could not read/);
  assert.equal(updateChip(info(), NOW).warning, undefined, "a fetch that worked says nothing");

  // Nothing behind and origin not reached: the last fetch's refs are all there is, and "최신" would be a guess.
  const blind = updateChip(info({ fetchError: "fatal: could not read from remote repository" }), NOW);
  assert.equal(blind.state, "unknown");
  assert.equal(blind.label, "확인 못 함");
  assert.equal(blind.heading, "origin에 닿지 못해 마지막으로 가져온 상태 그대로입니다");
  assert.equal(updateChip(info({ fetchedAt: undefined }), NOW).checked, "origin에서 가져온 적이 없습니다 · 2분 전 확인");
});
