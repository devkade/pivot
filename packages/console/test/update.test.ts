// The update chip's words: which state it says, what its label carries, and what the popover lists, for each stand a
// checkout can be in against its origin.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createElement, lazy } from "react";
import { renderToString } from "react-dom/server";
import type * as UpdateModule from "../src/parts/update/view.tsx";
import { refreshUpdate } from "../src/state/actions/lists.ts";
import type { UpdateInfo } from "../src/state/types.ts";
import { updateChip } from "../src/parts/update/chip.ts";
import { closeLoader, draw, load, only, tagged, walk } from "./tree.ts";

const update = await load<typeof UpdateModule>("parts/update/view.tsx");
after(closeLoader);

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

const info = (over: Partial<UpdateInfo> = {}): UpdateInfo => ({
  kind: "checkout",
  channel: "dev",
  branch: "dev",
  behind: 0,
  ahead: 0,
  commits: [],
  notes: [],
  needs: [],
  installOwed: false,
  buildOwed: false,
  versions: {
    installed: { version: "0.4.3", commit: "a".repeat(40) },
    newest: { version: "0.4.3", commit: "a".repeat(40) },
    running: { version: "0.4.3", commit: "a".repeat(40), startedAt: NOW - 40 * MINUTE },
  },
  restartNeeded: false,
  prepare: { phase: "idle", channel: "dev", did: [], at: NOW - 10 * MINUTE },
  fetchedAt: NOW - 20 * MINUTE,
  checkedAt: NOW - 2 * MINUTE,
  ...over,
});

test("while a view loads the built-in chip keeps this tab's notes and only its supplied command", () => {
  const view = lazy<typeof update.UpdatePopover>(() => new Promise(() => {}));
  const chip = updateChip(info({ behind: 1, notes: ["New release notes"] }), NOW);
  const html = renderToString(createElement(update.UpdateSlot, {
    chip, view, open: true, onOpen: () => {}, commands: { apply: () => {} },
  }));
  assert.ok(html.includes(chip.label));
  assert.match(html, /New release notes/);
  assert.equal(html.match(/<button /g)?.length, 1);
  assert.match(html, />업데이트<\/button>/);
});

test("a manual checkout update explains unrecognized paths", () => {
  const chip = updateChip(info({ devUpdate: 2, block: "unknown", behind: 1 }), NOW);
  assert.match(chip.heading, /경로.*수동/);
  assert.equal(chip.actions.apply, false);
});

test("a held dev sync names the block and the paths that caused it", () => {
  const chip = updateChip(info({ devUpdate: 2, block: "schema", behind: 3,
    planHolds: [{ block: "schema", paths: ["packages/host/src/storage.ts"] }],
  }), NOW);
  assert.match(chip.heading, /백업/);
  assert.match(chip.heading, /schema: packages\/host\/src\/storage\.ts/);
  assert.equal(chip.actions.apply, false);
});

test("dev offers one disk sync without a stale failure or release label", () => {
  const chip = updateChip(info({ devUpdate: 2, restartNeeded: true,
    request: { requestId: crypto.randomUUID(), safe: "b".repeat(40), target: "c".repeat(40), stage: "failed" },
  }), NOW);
  assert.equal(chip.progress, undefined);
  assert.equal(chip.check, false);
  assert.deepEqual(chip.actions, { apply: false, cancel: false, restartNow: true, restartAfterWork: false });
  assert.doesNotMatch(chip.versions.join(" "), /v0\.4\.3/);
});

test("only the approved dev request can be deferred, and only before handover", () => {
  const request = { requestId: crypto.randomUUID(), safe: "b".repeat(40), target: "a".repeat(40) };
  const chip = (stage: "waiting" | "handover" | "failed") => updateChip(info({ devUpdate: 2, behind: 1,
    request: { ...request, stage, waiting: "Ticket 2건" } }), NOW);
  assert.equal(chip("waiting").cancelId, request.requestId);
  assert.deepEqual(chip("waiting").actions, { apply: false, cancel: true, restartNow: false, restartAfterWork: false });
  assert.ok(chip("waiting").progress?.includes("Ticket 2건"));
  assert.equal(chip("handover").actions.cancel, false);
  assert.equal(chip("handover").actions.apply, false);
  assert.equal(chip("failed").actions.apply, true);
  assert.equal(chip("failed").state, "failed");
});

for (const kind of ["checkout", "release"]) {
  test(`rollback to the read-only ${kind} API removes the chip and its actions`, async () => {
    const previous = { kind, checkedAt: NOW, behind: 0, ahead: 0, commits: [], notes: [], needs: [], installOwed: false, buildOwed: false };
    const state = { update: info({ behind: 1 }) };
    const events: string[] = [];
    await refreshUpdate({
      state,
      client: { request: async () => previous },
      store: { emit: (event: string) => events.push(event) },
    } as unknown as Parameters<typeof refreshUpdate>[0]);
    assert.equal(state.update, undefined);
    assert.deepEqual(events, ["update"]);
  });
}

test("a rejected handoff shows the reason alongside both restart actions", () => {
  for (const phase of ["prepared", "restarting"] as const) {
    const chip = updateChip(info({ prepare: { phase, channel: "dev", did: [], at: NOW, error: "수동으로 재시작하세요" } }), NOW);
    assert.ok(chip.prepare?.lines.includes("수동으로 재시작하세요"));
    assert.doesNotMatch(chip.heading, /준비 완료/);
    assert.ok(chip.actions.restartNow && chip.actions.restartAfterWork);
  }
});

test("the notes list is headed for what it holds, not for when a bullet landed", () => {
  // The host reads the added bullets of the whole incoming `CHANGELOG.md` diff, so a note may already sit under a
  // released version (#564). One heading is true of a released bullet and an unreleased one alike, and the popover
  // never claims a bullet is unreleased.
  for (const notes of [["0.4.1에 릴리스된 변경"], ["아직 릴리스되지 않은 변경"], ["둘 다: 릴리스된 것", "아직 아닌 것"]]) {
    const chip = updateChip(info({ behind: 2, notes }), NOW);
    const root = draw(createElement(update.UpdatePopover, { chip }));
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
  const root = draw(createElement(update.UpdatePopover, { chip: updateChip(info({ behind: 1 }), NOW) }));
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

test("a release, an unread channel and a git that failed each say why nothing is compared", () => {
  // A release installation's own words: the installed tag, and the published release when it was read.
  const blind = updateChip(info({ kind: "release", versions: { installed: { tag: "v0.4.3", version: "0.4.3" } } }), NOW);
  assert.equal(blind.heading, "v0.4.3 릴리스입니다. 게시된 릴리스를 확인하지 못했습니다 (pivot check)");
  assert.equal(blind.checked, "2분 전 확인", "a release has no fetch of its own to report");
  assert.equal(blind.state, "unknown", "a release whose published set was never read is not called checked");
  assert.equal(blind.label, "확인 못 함");
  assert.equal(blind.attention, true, "an installation that could not be compared is not drawn as the quiet 최신");
  const newer = updateChip(info({ kind: "release", versions: { installed: { tag: "v0.4.3", version: "0.4.3" }, newest: { tag: "v0.4.5", version: "0.4.5", pin: "chosen" } } }), NOW);
  assert.equal(newer.state, "release", "a release that was read is its own stand, not a checkout that matches its origin");
  assert.equal(newer.label, "새 릴리스");
  assert.equal(newer.channel, "main · 게시된 릴리스");
  assert.match(newer.heading, /서비스와 supervisor가 재시작됩니다/);
  assert.match(newer.heading, /main 채널에 v0\.4\.5가 게시되어 있습니다/);
  assert.equal(newer.actions.apply, true, "the only press a release installation offers runs the release tool");
  const blocked = updateChip(info({ kind: "release", releaseBlocked: "supervisor 확인 필요", versions: {
    installed: { tag: "v0.4.3" }, newest: { tag: "v0.4.5", pin: "chosen" },
  }, releaseResult: { tag: "v0.4.5", stage: "failed", detail: "rollback completed" } }), NOW);
  assert.equal(blocked.actions.apply, false);
  assert.equal(blocked.state, "failed");
  assert.deepEqual(blocked.progress, ["v0.4.5 · 업데이트 실패", "rollback completed", "supervisor 확인 필요"]);
  const same = updateChip(info({ kind: "release", versions: { installed: { tag: "v0.4.5", version: "0.4.5" }, newest: { tag: "v0.4.5", version: "0.4.5" } } }), NOW);
  assert.equal(same.actions.apply, false, "a release installation on the newest release offers no press");

  // A release installation whose published set could not be read says why, in its own words rather than the checkout's.
  const unread = updateChip(info({ kind: "release", versions: { installed: { tag: "v0.4.3", version: "0.4.3" } }, fetchError: "gh: HTTP 502" }), NOW);
  assert.equal(unread.warning, "게시된 릴리스를 읽지 못했습니다: gh: HTTP 502");
  assert.equal(unread.actions.apply, false, "nothing is offered on a target that was never read");
  assert.equal(unread.state, "unknown", "and the chip does not call it checked");
  for (const [problem, heading] of [
    ["detached", "브랜치에 있지 않아 origin과 비교하지 않았습니다"],
    ["no-upstream", "이 브랜치의 짝이 origin에 없어 비교하지 않았습니다"],
    ["no-channel", "대상 채널의 원격 브랜치가 없어 비교하지 않았습니다"],
    ["git-failed", "git을 읽지 못해 origin과 비교하지 않았습니다"],
  ] as const) {
    const chip = updateChip(info({ branch: "work", problem }), NOW);
    assert.equal(chip.heading, heading);
    assert.equal(chip.state, "unknown", "nothing was compared, so the chip does not claim the checkout is current");
    assert.equal(chip.label, "확인 못 함");
    assert.equal(chip.attention, true);
  }
});

test("the channel, and the three versions, are what a person reads to tell a restart from an update", () => {
  const chip = updateChip(info({}), NOW);
  assert.equal(chip.channel, "dev · origin/dev", "which line this tree follows");
  assert.deepEqual(chip.versions, ["원격 최신 v0.4.3 (aaaaaaa) (origin/dev)", "이 checkout v0.4.3 (aaaaaaa)", "실행 중 v0.4.3 (aaaaaaa)"]);
  assert.equal(chip.actions.apply, false, "nothing behind and nothing owed: no press is offered");

  // Behind: the update press is offered, and says nothing about restarting anything.
  const behind = updateChip(info({ behind: 2, versions: { installed: { version: "0.4.3", commit: "a".repeat(40) }, newest: { version: "0.4.5", commit: "b".repeat(40) } } }), NOW);
  assert.equal(behind.actions.apply, true);
  assert.deepEqual([behind.actions.restartNow, behind.actions.restartAfterWork], [false, false], "activation is not part of the pull");

  // The checkout is current, and this process still runs older code: a restart, not an update, and said so.
  const stale = updateChip(
    info({
      restartNeeded: true,
      versions: { installed: { version: "0.4.5", commit: "b".repeat(40) }, newest: { version: "0.4.5", commit: "b".repeat(40) }, running: { version: "0.4.3", commit: "a".repeat(40), startedAt: NOW - 40 * MINUTE } },
    }),
    NOW,
  );
  assert.equal(stale.state, "restart");
  assert.equal(stale.label, "재시작 필요");
  assert.match(stale.owed[0] ?? "", /^실행 중인 코드가 checkout보다 오래됐습니다: 재시작하면 v0\.4\.5 \(bbbbbbb\)/);
  assert.equal(stale.actions.apply, false, "there is nothing to pull");
  assert.equal(stale.actions.restartNow, true, "and the person chooses when");
  assert.equal(stale.actions.restartAfterWork, true);
});

test("an isolated update offers restart only for the prepared base and remote target", () => {
  const from = "a".repeat(40);
  const to = "b".repeat(40);
  const prepare = { phase: "prepared", channel: "dev", from, to, did: ["console"], at: NOW } as const;
  const versions = { installed: { commit: from }, newest: { commit: to } };
  const staged = info({ prepare, versions, behind: 1, buildOwed: true });
  assert.equal(updateChip(staged, NOW).actions.restartNow, true);
  assert.equal(updateChip({ ...staged, versions: { ...versions, newest: { commit: "c".repeat(40) } } }, NOW).actions.restartNow, false);
});

test("an incomplete or changed checkout cannot use a previous build as proof of readiness", () => {
  const prepare = { phase: "prepared", channel: "dev", to: "a".repeat(40), did: ["console"], at: NOW } as const;
  const unknown = updateChip(info({ prepare, versions: {} }), NOW);
  assert.equal(unknown.label, "확인 못 함");
  assert.equal(unknown.actions.restartNow, false);
  const install = updateChip(info({ prepare, restartNeeded: true, installOwed: true }), NOW);
  const build = updateChip(info({ prepare: { ...prepare, did: [] }, restartNeeded: true, buildOwed: true }), NOW);
  assert.equal(install.label, "설치 필요");
  assert.equal(build.label, "빌드 필요");
  for (const chip of [install, build]) {
    assert.deepEqual(chip.actions, { apply: true, restartNow: false, restartAfterWork: false, cancel: true });
    assert.doesNotMatch(chip.heading, /준비 완료/);
  }
  const changed = updateChip(info({ prepare: { ...prepare, to: "b".repeat(40) }, buildOwed: true, restartNeeded: true }), NOW);
  assert.match(changed.heading, /대상이 바뀌었습니다/);
  assert.equal(changed.actions.restartNow, false);
  assert.equal(changed.actions.apply, true);
  assert.match(changed.owed.join(" "), /콘솔 빌드가 필요/);
  const failed = updateChip(info({ prepare: { ...prepare, phase: "failed", did: [], error: "콘솔 빌드 실패" }, restartNeeded: true, buildOwed: true }), NOW);
  assert.deepEqual(failed.actions, { apply: true, restartNow: false, restartAfterWork: false, cancel: false });
  assert.match(failed.prepare?.lines.join(" ") ?? "", /콘솔 빌드 실패/);
});

test("a verified console build and its restart are one decision until a restart is requested", () => {
  const prepared = updateChip(
    info({
      buildOwed: true,
      restartNeeded: true,
      prepare: { phase: "prepared", channel: "dev", from: "b".repeat(40), to: "a".repeat(40), did: ["deps", "console"], at: NOW - MINUTE },
    }),
    NOW,
  );
  assert.equal(prepared.state, "prepared");
  assert.equal(prepared.label, "업데이트 준비됨");
  assert.equal(prepared.heading, "준비 완료 · 적용하면 새 화면으로 전환됩니다");
  assert.match(prepared.prepare?.lines.join(" ") ?? "", /재시작/);
  assert.deepEqual(prepared.owed, []);
  assert.deepEqual(prepared.actions, { apply: false, restartNow: true, restartAfterWork: true, cancel: true });

  const queued = updateChip(
    info({ prepare: { phase: "prepared", channel: "dev", did: [], at: NOW - MINUTE, restart: { when: "after-work", requestedAt: NOW, waiting: "작업 중인 Ticket 1개" } } }),
    NOW,
  );
  assert.match(queued.prepare?.lines.join(" ") ?? "", /작업이 끝나면 재시작합니다 \(작업 중인 Ticket 1개\)/);
  assert.deepEqual(queued.actions, { apply: false, restartNow: false, restartAfterWork: false, cancel: true });
  assert.doesNotMatch(queued.heading, /준비 완료/);

  const stuck = updateChip(
    info({ prepare: { phase: "prepared", channel: "dev", did: [], at: NOW - 10 * MINUTE, restart: { when: "now", requestedAt: NOW - 5 * MINUTE } } }),
    NOW,
  );
  assert.equal(stuck.actions.cancel, false);
  assert.match(stuck.prepare?.lines.join(" ") ?? "", /프로세스가 아직 바뀌지 않았습니다/);

  const failed = updateChip(info({ prepare: { phase: "failed", channel: "dev", did: [], at: NOW, error: "pnpm install 실패\nERR_PNPM_OUTDATED_LOCKFILE" } }), NOW);
  assert.equal(failed.state, "failed");
  assert.equal(failed.label, "업데이트 실패");
  assert.match(failed.prepare?.lines[0] ?? "", /^업데이트가 실패했습니다: pnpm install 실패/);
  assert.equal(failed.actions.apply, true, "a failed update is retried, not stuck");
  assert.equal(failed.actions.restartNow, false, "and never by restarting a tree whose install failed");

  const preparing = updateChip(info({ prepare: { phase: "preparing", channel: "dev", did: [], at: NOW } }), NOW);
  assert.equal(preparing.label, "업데이트 중");
  assert.equal(preparing.actions.apply, false, "one press at a time");
});

test("a tree another branch or local changes hold back says so, and offers no press", () => {
  for (const [block, words] of [
    ["other-branch", "이 checkout은 대상 채널의 브랜치가 아니어서 업데이트하지 않습니다"],
    ["dirty", "커밋하지 않은 변경이 있어 업데이트할 수 없습니다. 커밋하거나 정리한 뒤 다시 시도하세요"],
    ["diverged", "이 checkout에만 있는 커밋이 있어 fast-forward가 아닙니다"],
  ] as const) {
    const chip = updateChip(info({ behind: 2, block }), NOW);
    assert.equal(chip.block, words);
    assert.equal(chip.actions.apply, false, `${block}: a pull nobody asked for is not a button`);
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
