# Long function refactor plan

Status: round 1 done. All seven PRs are on main: P1 to P3 and P5 to P7 in `f53046a`, P4 in `fa7c79e`. `decisions.tsv` is the run's trail, and `prs/` holds the PR bodies written for it. Round 2 (Q1 to Q6, at the end of this file) is planned and not started: it needs the operator's go like round 1 did.

This plan splits the longest functions in Pivot and removes the two runtime import cycles, with no change in behaviour. It is for the next engineer who owns `runtime.ts`, the Discord messenger, or the host. Each of them reads one smaller function instead of a 300 line closure. The rule is that every PR keeps its behaviour pins green and a `verify-pivot` journey passes at its head. The PRs are P1 (core read cycle), P2 (host config cycle), P3 (cycle check), P4 (messenger), P5 (migrate), P6 (server handle), and P7 (core open). Six of them are built in parallel. Only P3 waits, for P1 and P2. Sizes come from `verify-codebase` at `27ae81f` and a TypeScript parse of every function.

## How to read this

One box is one unit of work. Every box names the evidence that checks it. A nested box is a sub-step of the box above it. Check a box only when its evidence exists, a file, a log line, a screenshot, a test run, or a SHA. The body is a how-to. The appendices explain and record.

The root is the agent that runs this plan. An owner is the agent that builds one PR. The operator is the person who lands the PRs. Pivot terms such as Ticket, Executor, and Main are defined in `GLOSSARY.md`. A function length is the count of lines from its first line to its closing brace.

The program runs `~/.agents/skills/poteto-mode/playbooks/autopilot-stack.md`. The root builds and verifies every PR and stops each one at merge-ready. The operator lands P1 to P7.

Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

## Program checklist

### Arm the program

- [ ] State the protocol and this plan to the operator, then stop. Start execution only on the operator's explicit go.
- [ ] Read these from trunk at program start. Re-read them at every tick.
  - [ ] `git show origin/main:AGENTS.md`
  - [ ] `git show origin/main:.agents/skills/verify-pivot/SKILL.md`
  - [ ] `git show origin/main:.agents/skills/verify-ticket-periods/SKILL.md`
  - [ ] `git show origin/main:.agents/skills/verify-codebase/SKILL.md`
  - [ ] Read `~/.agents/skills/poteto-mode/playbooks/autopilot-stack.md`, `~/.agents/skills/poteto-mode/playbooks/refactoring.md`, `~/.agents/skills/swarm/SKILL.md`, and `~/.agents/skills/poteto-mode/playbooks/opening-a-pr.md`. These live outside the repository, so `git show` does not reach them.
- [ ] On the operator's go, arm the audit tick as `/loop 1h` with the tick prompt below. Never leave the cadence to memory.
- [ ] Use this tick prompt, verbatim. "Re-read the execution playbook from trunk. Audit the operation against it and fix drift in this tick. Probe every active lane and judge progress by side effects only. Stand down a stuck lane and dispatch its replacement now. Then post a short status message to the operator in chat only when the audit found a tracked change that no earlier status message reported, such as a PR opened, a code-ready head, a round launched or closed, a verdict, a merge, a stuck agent and the action taken, a blocker added or cleared, or a decision only the operator can make. Name every such change and nothing else. Do not repeat a table, the merged list, or an unchanged blocker. If the audit found none, end the turn with no reply text. Either way, log this tick's row in your decision trail. The row names the items reported, or none."
- [ ] On the operator's hold or stand-down, send every owner a zero-writes order at once.

### Spawn owners

- [ ] Spawn one owner per PR with the full lifecycle the execution playbook names. Each owner works in its own worktree under `~/.pi/agent/wt/` and runs `npm ci` there first, so `@pivot/*` resolves to that worktree.
- [ ] Follow this dependency graph. Start dependent work only after its parent merges, or base it on the parent branch when the execution playbook stacks.
  - [ ] P1, P2, P4, P5, P6, and P7 are independent and first. All six branch from `main` and run in parallel.
  - [ ] P3 after P1 and P2. P3 stacks on both.
- [ ] Hold the file boundaries.
  - [ ] P1 touches only `packages/core/src/read.ts`, `packages/core/src/search.ts`, the new `packages/core/src/ticket-view.ts`, and `packages/core/test/`.
  - [ ] P2 touches only `packages/host/src/` files that import `ConfigError`, the new `packages/host/src/config-error.ts`, and `packages/host/test/`.
  - [ ] P3 touches only `scripts/check-deps.ts` and its test.
  - [ ] P4 touches only `extensions/messenger/`.
  - [ ] P5 touches only `packages/host/src/migrate.ts` and `packages/host/test/migrate.test.ts`.
  - [ ] P6 touches only `packages/host/src/server/handle.ts` and `packages/host/test/server-*.test.ts`.
  - [ ] P7 touches only `packages/core/src/runtime.ts` and `packages/core/test/`.
- [ ] Hold the review gate. No PR changes an interaction, so no PR waits for an operator review.

### PR mechanics, for every PR

- [ ] Use `gh` for every PR operation. This machine has no `origin` CLI. Never require `gt`.
- [ ] Open the PR ready, never draft, per **Opening a PR**. Use `gh pr create --base <base-branch>` against `devkade/pivot`. A stack child targets its parent branch.
- [ ] Run `npm run check:changed` once before the PR-facing push. Push with hooks on (`git config core.hooksPath .githooks`).
- [ ] Run `/deslop` before each commit and `/no-comments` before review. Pi has no `deslop`, so reread the diff and cut slop by hand.
- [ ] Skipped in Pi, Bugbot triage. Bugbot does not run on this repository. Record the skip in the PR body.
- [ ] Rebase onto current trunk before the code-ready report and babysit. Keep that merge base in fix rounds. Rebase again only at merge prep, on a `git merge-tree` conflict with trunk, on a CI failure that comes from a change on trunk, or when a known concurrent change to the same files lands.
- [ ] Commit in this order, per the Refactoring playbook. The new pin test first, then the subtraction, then the move. Each commit stays green on its own.

### Verdict and merge, for every PR

- [ ] A full swarm runs once, at the code-ready head. Another full swarm runs only for new behavior, a redesign, or a large new diff. A rebase, a merge-conflict resolution, or a minor fix gets a single verifier at the new head, and a wording-only change gets none. Run each full swarm per `~/.agents/skills/swarm/SKILL.md`. One gates lane runs `npm run check`. The ten live lanes come from the PR's **Verify, live** block. The perf lane comes from its **Verify, perf** block. Two or more audit lanes, each with its own focus, read the diff and the receipts and distrust the PR body. The root audits the receipts in the merge-ready report before the verdict.
- [ ] Judge every finding by the execution playbook's blocking rule. The verdict is clean when none blocks. A failure on trunk behavior in a lane marked `Regression lane against trunk.` is recorded against trunk and does not block the PR. A new head gets a fresh verdict, except for results that stay valid under the patch-id rule in `~/.agents/skills/poteto-mode/playbooks/shipping.md`.
- [ ] The root appends a PR with a clean verdict to the base-branch stack and stops at merge-ready. The operator lands the stack bottom-up. A rebase that leaves the patch-id unchanged keeps the verdict, per the patch-id rule in `shipping.md`.

### Boot recipe, for every live lane

Pivot has no cloud VMs here. Each lane runs in its own worktree. `verify-pivot` allows one verify host at a time, so the Discord lanes of one PR share one verify host and run one after another. The e2e lanes run in parallel.

- [ ] `git fetch origin <head-branch> && git checkout <head SHA>`, then `npm ci`.
- [ ] For a Discord lane, run `.agents/skills/verify-pivot/scripts/doctor.sh`, then `launch.sh`, and wait for the `ready` line. Run `stop.sh` after the last Discord lane of the PR.
- [ ] Deliver input only through `say.sh`, `wait-for.sh`, `wait-ticket.sh`, `crash.sh`, and `launch.sh --restart`. Read-only diagnostics are `doctor.sh`, `messages.ts`, `spans.sh`, and `npm run status -w @pivot/host`.
- [ ] Save every transcript with `transcript.sh` to `/tmp/swarm-<pr-id>/worker-<n>/<slug>.txt` and return the paths with the report. Discord has no screen to capture, so the transcript and the spans are the screenshot.

## Break the core read cycle (P1)

**Depends on.** None.

**Files.**

- [ ] Create `packages/core/src/ticket-view.ts`.
- [ ] Edit `packages/core/src/read.ts`.
- [ ] Edit `packages/core/src/search.ts`.

**Build.**

- [ ] Move `ticketView` and the helpers only it uses from `read.ts` to `ticket-view.ts`. `search.ts` imports `ticketView` from `ticket-view.ts`. Keep `LIST_MAX_LIMIT`, `LIVE_STATUSES`, and `TICKET_STATUSES` in `search.ts` so `status.ts`, `compaction.ts`, and `tools.ts` stay untouched.

**You see.**

- [ ] `node .agents/skills/verify-codebase/scripts/metrics.ts --tests none` lists no runtime cycle through `read.ts` and `search.ts`.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `packages/core/test/read-tickets.test.ts`, `read-health.test.ts`, `read-ids.test.ts`, and `read-tools.test.ts` pass unchanged. Run `node --test packages/core/test/read-*.test.ts`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Post "Write hello.txt containing hi and tell me when done." on trunk and on head. Save `p1-hello.txt`. Pass when both runs post an `On it` ack and a result in the same thread.
- [ ] Lane 2. Open two Tickets, then ask Pivot in the channel which Tickets are open. Save `p1-find-open.txt`. Pass when the answer names both Tickets and the `find_tickets` span appears in `spans.sh`.
- [ ] Lane 3. Ask for Tickets that match a word from one title. Save `p1-find-term.txt`. Pass when only the matching Ticket is named.
- [ ] Lane 4. Finish one Ticket, then ask for completed Tickets. Save `p1-find-done.txt`. Pass when the finished Ticket is listed as completed.
- [ ] Lane 5. Ask Pivot for its health board. Save `p1-health.txt`. Pass when the answer lists the messenger and the Executor with no error.
- [ ] Lane 6. Stop a running Ticket, then ask for open Tickets. Save `p1-stop-read.txt`. Pass when the stopped Ticket is absent from the open list.
- [ ] Lane 7. Restart the host with `launch.sh --restart`, then ask for open Tickets. Save `p1-restart-read.txt`. Pass when the list after the restart equals the list before.
- [ ] Lane 8. Run `npm run status -w @pivot/host` against the verify home. Save `p1-status.txt`. Pass when it prints the open Tickets that lane 2 opened.
- [ ] Lane 9. Run `npm run test:e2e:affected -- --base main` at head. Save `p1-e2e-affected.txt`. Pass when it exits 0.
- [ ] Lane 10. Run `node --test 'packages/e2e/test/follow/**/*.test.ts'`. Save `p1-e2e-follow.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The core unit area time from `verify-codebase` and the list of runtime import cycles.
- [ ] Probe. Run `node .agents/skills/verify-codebase/scripts/metrics.ts --tests fast --out <dir>` at trunk, head, and trunk again, with the doctor's load warning absent.
- [ ] Baseline. Record the trunk core unit time and the trunk cycle list first.
- [ ] Rule. Head fails when the core unit time is more than 10 percent above the slower trunk run, or when the cycle list still names `read.ts` or `search.ts`.

**Review gate.** None. P1 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P1 to the base-branch stack and the operator lands it bottom-up.

## Break the host config cycle (P2)

**Depends on.** None.

**Files.**

- [ ] Create `packages/host/src/config-error.ts`.
- [ ] Edit `packages/host/src/config.ts`, `agent-entries.ts`, `home-layout.ts`, and every other `packages/host/src` file that imports `ConfigError`.

**Build.**

- [ ] Move `ConfigError` from `config.ts` to `config-error.ts`. Point every importer at `config-error.ts` in the same commit. Leave no re-export in `config.ts`.

**You see.**

- [ ] `metrics.ts --tests none` lists no runtime cycle through `agent-entries.ts`, `config.ts`, and `home-layout.ts`.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The host unit tests pass unchanged. Run `node --test 'packages/host/test/**/*.test.ts'`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Post the hello.txt request on trunk and on head. Save `p2-hello.txt`. Pass when both runs post an ack and a result.
- [ ] Lane 2. Run `npm run check-config -w @pivot/host` on the verify config. Save `p2-check-config.txt`. Pass when it exits 0.
- [ ] Lane 3. Add a duplicate extension entry to a copy of the config and run `check-config`. Save `p2-dup-entry.txt`. Pass when it exits 78 and names both entries.
- [ ] Lane 4. Point `check-config` at a home with a legacy layout. Save `p2-legacy.txt`. Pass when it exits 78 and names the migrate command.
- [ ] Lane 5. Run `npm run prompts -w @pivot/host`. Save `p2-prompts.txt`. Pass when the output equals the trunk output byte for byte.
- [ ] Lane 6. Launch the verify host under `PIVOT_VERIFY_SUPERVISOR=1`, then save a config change. Save `p2-reload.txt`. Pass when the supervisor reloads and the next hello request still gets a result.
- [ ] Lane 7. Start the host with a broken `config.json`. Save `p2-broken.txt`. Pass when the host exits 78 and the log names the file.
- [ ] Lane 8. Restart the host with `launch.sh --restart`. Save `p2-restart.txt`. Pass when `doctor.sh` reports ok after the restart.
- [ ] Lane 9. Run `npm run test:e2e:affected -- --base main`. Save `p2-e2e-affected.txt`. Pass when it exits 0.
- [ ] Lane 10. Run `node --test 'packages/e2e/test/swap/**/*.test.ts'`. Save `p2-e2e-swap.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The host unit area time and the list of runtime import cycles.
- [ ] Probe. Run `metrics.ts --tests fast` at trunk, head, and trunk again, with the load warning absent.
- [ ] Baseline. Record the trunk host unit time and the trunk cycle list first.
- [ ] Rule. Head fails when the host unit time is more than 10 percent above the slower trunk run, or when the cycle list still names `config.ts`.

**Review gate.** None. P2 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P2 to the base-branch stack and the operator lands it bottom-up.

## Fail the build on a runtime import cycle (P3)

**Depends on.** P1 and P2.

**Files.**

- [ ] Edit `scripts/check-deps.ts`.
- [ ] Edit `scripts/check-deps.test.ts`.

**Build.**

- [ ] Add rule `B16` to `check-deps.ts`. It fails on any runtime value-import cycle in `packages/*/src` and `extensions/*/src`. Reuse the cycle search in `.agents/skills/verify-codebase/scripts/metrics.ts`, lines 142 to 176. Type-only imports stay allowed.

**You see.**

- [ ] `npm run check:deps` exits 0 at head. With the P1 move reverted locally, it exits 1 and prints `B16` with the two file names.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The `check-deps` test gains a case with a two-file runtime cycle that fails and a type-only cycle that passes. Run `node --test scripts/check-deps.test.ts`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run `npm run check:deps` on trunk and on head. Save `p3-deps.txt`. Pass when both exit 0 and head prints `B16` among its rules.
- [ ] Lane 2. Add an import from `search.ts` back into `read.ts` in a scratch commit. Save `p3-core-cycle.txt`. Pass when `check:deps` exits 1 and names both files.
- [ ] Lane 3. Add an import from `config.ts` back into `config-error.ts`. Save `p3-host-cycle.txt`. Pass when `check:deps` exits 1 and names both files.
- [ ] Lane 4. Add a three-file cycle in `extensions/watchdog/src`. Save `p3-ext-cycle.txt`. Pass when `check:deps` exits 1 and names all three files.
- [ ] Lane 5. Add a type-only cycle. Save `p3-type-cycle.txt`. Pass when `check:deps` exits 0.
- [ ] Lane 6. Run the pre-commit hook on a commit with a cycle. Save `p3-hook.txt`. Pass when the commit is refused.
- [ ] Lane 7. Run `npm run check:changed` on a clean head. Save `p3-changed.txt`. Pass when it exits 0.
- [ ] Lane 8. Run `metrics.ts --tests none`. Save `p3-metrics.txt`. Pass when it reports 0 runtime cycles.
- [ ] Lane 9. Post the hello.txt request on the verify host. Save `p3-hello.txt`. Pass when an ack and a result arrive.
- [ ] Lane 10. Run `npm run check` once. Save `p3-check.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The wall time of `npm run check:deps`.
- [ ] Probe. Run `time npm run check:deps` five times each at trunk and at head, interleaved.
- [ ] Baseline. Record the trunk median first.
- [ ] Rule. Head fails when its median is more than 1 second above the trunk median.

**Review gate.** None. P3 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P3 above P1 and P2 and the operator lands it bottom-up.

## Split the Discord messenger factory (P4)

**Depends on.** None.

**Files.**

- [ ] Edit `extensions/messenger/src/index.ts`.
- [ ] Create `extensions/messenger/src/addressing.ts` and `extensions/messenger/src/paging.ts`.
- [ ] Edit `extensions/messenger/test/extension.test.ts` and `catch-up.test.ts`.

**Build.**

- [ ] Add pin tests first. One test covers `inScope` making a channel watched through a thread parent. One test covers the `health()` status moving to `catch-up` and back.
- [ ] Replace the duplicate page loops in `findOwnChunks` and `catchUpChannel` with one `paginate` function in `paging.ts`.
- [ ] Move `isOpened`, `isPivotThread`, `isAddressed`, and `toTrigger` to `addressing.ts`. Each takes the state it reads as arguments.
- [ ] Move `send` out of the extension literal into a named function that takes `replyTarget`, `botMessageIds`, `sentIds`, `transport`, and `now`.
- [ ] Keep the mutable state of `start` in its closure. Do not add a state object.

**You see.**

- [ ] `createDiscordMessenger` is under 200 lines, down from 386.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The two new pins and every existing messenger test pass. Run `node --test 'extensions/messenger/test/**/*.test.ts'`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Post the hello.txt request on trunk and on head. Save `p4-hello.txt`. Pass when both runs post the 👀 reaction, the ack in a thread named by the message id, and the result.
- [ ] Lane 2. Follow up in the thread with `say.sh --in <thread> --plain`. Save `p4-followup.txt`. Pass when Pivot answers in the same thread with no mention.
- [ ] Lane 3. Post in the channel without a mention. Save `p4-unaddressed.txt`. Pass when Pivot does not react and opens no thread.
- [ ] Lane 4. Reply to a Pivot message with `say.sh --reply`. Save `p4-reply.txt`. Pass when Pivot treats it as addressed.
- [ ] Lane 5. Ask for a result longer than 2,000 characters. Save `p4-long.txt`. Pass when the result arrives as several posts in order and `spans.sh` shows one `pivot.outbox.send` span.
- [ ] Lane 6. Stop the host with `crash.sh`, post two messages, then restart. Save `p4-catch-up.txt`. Pass when both messages get an ack after the restart.
- [ ] Lane 7. Crash the host while a long result is being sent, then restart. Save `p4-resend.txt`. Pass when no piece of the result is posted twice.
- [ ] Lane 8. Open three threads at once. Save `p4-concurrent.txt`. Pass when each thread gets its own ack and result.
- [ ] Lane 9. Run `node --test packages/e2e/test/messenger/*.test.ts`. Save `p4-e2e-messenger.txt`. Pass when it exits 0.
- [ ] Lane 10. Run `node --test 'packages/e2e/test/user/**/*.test.ts'`. Save `p4-e2e-user.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The time from the person's post to the ack in lane 1, and the messenger unit area time.
- [ ] Probe. Run lane 1 three times at trunk and three times at head, interleaved. Run `metrics.ts --tests fast` at both.
- [ ] Baseline. Record the trunk median ack time and the trunk messenger unit time first.
- [ ] Rule. Head fails when its median ack time is more than 20 percent above trunk, or its unit time more than 10 percent above trunk.

**Review gate.** None. P4 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P4 to the base-branch stack and the operator lands it bottom-up.

## Split the migrate command (P5)

**Depends on.** None.

**Files.**

- [ ] Edit `packages/host/src/migrate.ts`.
- [ ] Edit `packages/host/test/migrate.test.ts`.

**Build.**

- [ ] Add a pin test first that asserts the printed undo lines and their order for a full move.
- [ ] Move the five config key moves into one private function `migrateConfig(root)` that returns the new config and the list of moved keys, with no I/O.
- [ ] Move the pre-flight refusals into a private function that returns the list of errors.
- [ ] Keep the numbered move steps in `runMigrate`. They share `undo`, the step counter, and `did()`.

**You see.**

- [ ] `runMigrate` is under 150 lines, down from 278.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The undo-order pin and the 17 existing migrate tests pass. Run `node --test packages/host/test/migrate.test.ts`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run `npm run migrate -w @pivot/host` on two copies of one legacy home, one with trunk and one with head. Save `p5-migrate.txt`. Pass when both homes end with the same file tree and the same printed lines.
- [ ] Lane 2. Run migrate twice on one home. Save `p5-idempotent.txt`. Pass when the second run changes nothing.
- [ ] Lane 3. Run migrate while a host runs on that home. Save `p5-live.txt`. Pass when migrate refuses and changes nothing.
- [ ] Lane 4. Run migrate on a home with both the old and the new `AGENTS.md`. Save `p5-collision.txt`. Pass when migrate refuses before any move.
- [ ] Lane 5. Run migrate in settings-only mode on a config with all five old keys. Save `p5-settings.txt`. Pass when the config matches the trunk result.
- [ ] Lane 6. Follow the printed undo lines on a migrated home. Save `p5-undo.txt`. Pass when the home returns to its original tree.
- [ ] Lane 7. Launch the verify host on a migrated home copy. Save `p5-launch.txt`. Pass when `doctor.sh` reports ok.
- [ ] Lane 8. Post the hello.txt request to that host. Save `p5-hello.txt`. Pass when an ack and a result arrive.
- [ ] Lane 9. Run `npm run check-config -w @pivot/host` on the migrated config. Save `p5-check-config.txt`. Pass when it exits 0.
- [ ] Lane 10. Run `npm run test:e2e:affected -- --base main`. Save `p5-e2e-affected.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The wall time of `npm run migrate` on the lane 1 home.
- [ ] Probe. Run migrate on fresh copies five times at trunk and five times at head, interleaved.
- [ ] Baseline. Record the trunk median first.
- [ ] Rule. Head fails when its median is more than 20 percent above the trunk median.

**Review gate.** None. P5 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P5 to the base-branch stack and the operator lands it bottom-up.

## Split the server request handler (P6)

**Depends on.** None.

**Files.**

- [ ] Edit `packages/host/src/server/handle.ts`.
- [ ] Edit `packages/host/test/server-http.test.ts`.

**Build.**

- [ ] Add pin tests first for the `say` and `deliver` refusals when the Ticket is missing or started from another source.
- [ ] Move the `configure`, `say`, `deliver`, and `webhook` cases into named functions. Leave the one-line pass-through cases in the `switch`.

**You see.**

- [ ] `handle` is under 120 lines, down from 194.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The new pins and the server tests pass. Run `node --test packages/host/test/server-*.test.ts`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Send a `say` request to the host server on trunk and on head. Save `p6-say.txt`. Pass when both open a Ticket and post its ack in Discord.
- [ ] Lane 2. Send `deliver` to an open Ticket. Save `p6-deliver.txt`. Pass when the Executor receives the text and the thread shows the answer.
- [ ] Lane 3. Send `deliver` to a missing Ticket. Save `p6-deliver-missing.txt`. Pass when the reply is the same error as on trunk.
- [ ] Lane 4. Send `configure` with an out-of-range value. Save `p6-configure.txt`. Pass when the value is clamped as on trunk.
- [ ] Lane 5. Send a webhook through the door and through the public route. Save `p6-webhook.txt`. Pass when each gets the trust level it gets on trunk.
- [ ] Lane 6. Follow a Ticket over SSE while it runs. Save `p6-follow.txt`. Pass when the entries arrive in order and the stream ends at the result.
- [ ] Lane 7. Send `abort` to a running Main turn. Save `p6-abort.txt`. Pass when the turn stops and Pivot accepts the next message.
- [ ] Lane 8. Send `kill-job` to a running Job. Save `p6-kill-job.txt`. Pass when the Job ends as killed.
- [ ] Lane 9. Run `node --test 'packages/e2e/test/webhook/**/*.test.ts'`. Save `p6-e2e-webhook.txt`. Pass when it exits 0.
- [ ] Lane 10. Run `npm run test:e2e:affected -- --base main`. Save `p6-e2e-affected.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The response time of a `ticket` read request to the host server.
- [ ] Probe. Send 200 `ticket` requests at trunk and at head, interleaved in blocks of 20.
- [ ] Baseline. Record the trunk median first.
- [ ] Rule. Head fails when its median is more than 10 percent above the trunk median.

**Review gate.** None. P6 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P6 to the base-branch stack and the operator lands it bottom-up.

## Split the core open sequence (P7)

**Depends on.** None.

**Files.**

- [ ] Edit `packages/core/src/runtime.ts`.
- [ ] Create `packages/core/test/open-rollback.test.ts` and `packages/core/test/lock-order.test.ts`.

**Build.**

- [ ] Add pin tests first. One test fails a messenger start and checks that the extension handles and the sweeper stop. One test checks that `lock` runs two calls on one key in order and two keys at once. One test checks whether a tool call can reach `runtimeOf()` before `shared.current` is set.
- [ ] Delete `mainCodemode` and the three branches that read it. It is always `undefined`.
- [ ] Move the reopen block that re-applies the prompt, `cwd`, the extension bundle, and the model into `reconcileRoot(root, mainBundle)`.
- [ ] Move `guarded`, `sessionEnded`, and the `api` object into a function that takes `runtime`, `flags`, and `harness`.
- [ ] Keep the `Runtime` object, the `lock` tails, and the startup and watchdog blocks in `open`. They share `handles`, `watchdogs`, `restarting`, and the `get api()` forward reference.

**You see.**

- [ ] `open` is under 265 lines, down from 310. (The plan first said 220; the blocks its keep list holds in `open` already exceed that, so 265 is the bar a reviewer should hold it to.)

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The three new pins and the core suite pass, including `restart-sources.test.ts`, `main-agent-entry.test.ts`, `start-stop-gap.test.ts`, and `recovery/recovery-points.test.ts`. Run `node --test 'packages/core/test/**/*.test.ts'`.
- [ ] `verification/ticket-periods/run.sh` exits 0 with `PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH`, because `runtime.ts` holds the lock. `sync-check.sh` exits 1 at this base on plain main: the model sync commit predates three core files main moved that this branch never touches. Check that the lock itself is byte-identical instead.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on `sonnet` at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Post the hello.txt request on trunk and on head. Save `p7-hello.txt`. Pass when both runs post an ack and a result.
- [ ] Lane 2. Restart the host with `launch.sh --restart` while a Ticket runs. Save `p7-restart.txt`. Pass when the Ticket resumes and posts one result.
- [ ] Lane 3. Crash the host with `crash.sh` while a Ticket runs, then relaunch. Save `p7-crash.txt`. Pass when Recovery resumes the Ticket and posts one result.
- [ ] Lane 4. Stop a running Ticket from the thread. Save `p7-stop.txt`. Pass when Pivot posts that it stopped and no result follows.
- [ ] Lane 5. Change the model in the config and restart. Save `p7-model.txt`. Pass when `npm run prompts -w @pivot/host` and the next turn's span show the new model.
- [ ] Lane 6. Change the main prompt file and restart. Save `p7-prompt.txt`. Pass when the next turn uses the new prompt.
- [ ] Lane 7. Save a config change under `PIVOT_VERIFY_SUPERVISOR=1`. Save `p7-reload.txt`. Pass when the extensions reload and a hello request still gets a result.
- [ ] Lane 8. Launch with a messenger that cannot connect. Save `p7-start-fail.txt`. Pass when the host exits and leaves no sweeper or extension process behind.
- [ ] Lane 9. Run `node --test 'packages/e2e/test/recovery/**/*.test.ts'` with `PIVOT_KILL_SET=merge`. Save `p7-e2e-recovery.txt`. Pass when it exits 0.
- [ ] Lane 10. Run `node --test 'packages/e2e/test/stop/**/*.test.ts'`. Save `p7-e2e-stop.txt`. Pass when it exits 0.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The time from `launch.sh` to the `pivot: open (attempt 1)` log line, and the core unit area time.
- [ ] Probe. Launch three times at trunk and three times at head, interleaved. Run `metrics.ts --tests fast` at both.
- [ ] Baseline. Record the trunk median open time and the trunk core unit time first.
- [ ] Rule. Head fails when its median open time is more than 10 percent above trunk, or its unit time more than 10 percent above trunk.

**Review gate.** None. P7 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage skipped in Pi, recorded in the PR body.
- [ ] Rebased onto current trunk after the verdict, patch-id unchanged.
- [ ] The root appends P7 to the base-branch stack and the operator lands it bottom-up.

## Close the program

- [ ] Every box above is checked with its evidence.
- [ ] Run `metrics.ts --tests full --baseline <the 27ae81f report>` and attach `metrics.md`. It shows 0 runtime cycles and the four target functions under their limits.
- [ ] Reply to the operator with the report the execution playbook names.

## Appendix A. Prototype evidence

No prototype ran. The planning questions were design calls, and the principles settle them. Appendix B records each one.

One question stays unproven. A tool call may reach `runtimeOf()` before `open` sets `shared.current`. No test covers that window. P7 writes that test first. If it shows the window is reachable, P7 stops and the finding becomes its own Bug fix.

## Appendix B. Alternatives rejected

**One state object for the messenger.** Grouping `queue`, `retries`, `behind`, `cursor`, `replyTarget`, and `catchUpAt` into one object makes `start` testable in parts. It also touches every line that reads them. P4 keeps the closure and moves only the code that reads state.

**Splitting the `Runtime` object out of `open`.** The object reads `api` through a getter before `api` exists. Moving it needs a second pass to wire `api`, which adds a state that can be wrong. P7 leaves it in place.

**A module for the migrate config moves.** A new file adds an import for one caller. P5 uses private functions in `migrate.ts`.

**One function per `handle` case.** Most cases are one line. A named function for each adds a jump for the reader and saves nothing. P6 names only the four cases that hold logic.

**Keeping cycle detection in `verify-codebase` only.** A report nobody runs before a commit lets a cycle come back. P3 makes `check:deps` fail on it.

## Appendix C. Risks

**Java is off the PATH.** `java -version` fails on this Mac, but Homebrew's `openjdk@21` is installed at `/opt/homebrew/opt/openjdk@21/bin`. P7 needs `verification/ticket-periods/run.sh`, so the P7 owner runs it with `PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH`.

**One verify host at a time.** `launch.sh` refuses a second verify run. Six PRs in parallel share one Discord channel, so their Discord lanes queue. The root runs the Discord lanes of one PR at a time. The e2e lanes do not wait.

**Machine load.** The machine ran at a load of 14 on 10 cores during the first measurement. Every perf rule needs the doctor's load warning absent at both trunk and head, or the perf box stays unchecked.

**Undo order in P5.** No test asserted the printed undo lines before P5. P5 adds that pin before it moves any step.

**Hash-pinned prompts.** No PR edits `prompts/*.md`. If a move touches a file under `prompts/`, the owner stops and reports it.

## Appendix D. Links and reading list

Read `AGENTS.md`, `docs/architecture/overview.md`, and `GLOSSARY.md` before editing. P7 reads `.agents/skills/verify-ticket-periods/SKILL.md` too. P7 gets `~/.agents/skills/interrogate/SKILL.md` because it touches the open sequence and the lock. The root keeps the trail per `~/.agents/skills/show-me-your-work/SKILL.md` under `.scratch/refactor-long-functions/`.

## Round 2: the six longest functions left (Q1 to Q6)

Planned 2026-11-24 from the structural comparison with pi; not started. Sizes are measured at `5ed050d` from the first line to the closing brace. The same rules as round 1 hold: no behaviour change, pins first, one PR per function, a `verify-pivot` journey at each head, and the round-1 rejections in Appendix B stay rejected (no state object for the messenger, the `Runtime` object stays in `open`). Every move keeps model-read text byte for byte: tool descriptions come from hash-pinned `prompts/tools/*.md` and the inline schema `description` strings move as they are. New code passes `npm run lint` once the lint gate is on main.

| PR | Function | Where | Lines | Target |
|---|---|---|---|---|
| Q1 | `createCoreExtensions` | `packages/core/src/tools.ts:76` | 326 | under 40 |
| Q2 | `createDiscordMessenger` | `extensions/messenger/src/index.ts:120` | 190 | under 100 |
| Q3 | `createReceiver` | `extensions/messenger/src/receiver.ts:42` | 192 (`start` 143) | under 120 (`start` under 90) |
| Q4 | `createSupervisor` | `packages/host/src/supervisor.ts:133` | 280 | under 180 |
| Q5 | `createPivotCore` | `packages/core/src/runtime.ts:108` | 381 (`open` 261) | under 120 (`open` under 160) |
| Q6 | `deliver` | `packages/core/src/deliver.ts:107` | 178 | under 90 |

Order: Q1, Q2 and Q4 are independent and go first. Q3 follows Q2 (same package, both read `botUserId` and the reply target). Q5 follows Q1 (it composes the extensions Q1 builds). Q6 goes last and alone: it is a Ticket period file.

### Q1. Split the core tools by role

- [ ] **What is inside.** Ten `defineTool` calls in one closure over `runtimeOf` and `tasks`: seven Main tools (`create_ticket` 77, `deliver` 110, `reply` 148, `stop_ticket` 172, `read_ticket` 196, `find_tickets` 213, `read_health` 251), two Executor tools (`report` 266, `progress` 308), the tool-only `shell_job_open` (350), and the two shared list schemas (193-194). The module-level helpers (`text`, `failure`, `triggerFailure`, `idOf`, `shownId`, `TRIGGER_REF_SHAPE`) serve all of them.
- [ ] **Split.** `main-tools.ts` exports `mainTools(runtimeOf)` (the seven, with the list schemas); `executor-tools.ts` exports `executorTools(runtimeOf)` (`report`, `progress`); `shell-job-tool.ts` exports `shellJobOpenTool(runtimeOf, jobTask)` with `SHELL_JOB_OPEN`, `ORIGIN_ENTRIES` and `originOf` (only this tool reads Main's history for an origin); `tool-results.ts` holds the shared helpers. `createCoreExtensions` keeps only the two `defineExtension` calls and the task list.
- [ ] **Seam.** `runtimeOf` is the state every tool shares; no tool reads another's closure. `shell_job_open` also needs `tasks.Job` (its `execute` calls `api.createTask(tasks.Job, …)`), so it takes the Job task as an argument; the rest of `tasks` stays in `createCoreExtensions` for the extension's `tasks` field.
- [ ] **Risk.** check:deps B13 keeps period tool names in the core: all files stay in `packages/core/src`. A description string moved by hand is the likely slip; pin it with a test that the composed extensions' tool names and descriptions equal a snapshot taken before the move.
- [ ] **Covering tests.** `read-tools.test.ts`, `reply-tool.test.ts`, `attention-tools.test.ts`, `create-ticket.test.ts`, the `progress` tests, `main-agent-entry.test.ts`.
- [ ] **Verify.** `node --test 'packages/core/test/**/*.test.ts'`; `verify-pivot` hello journey plus a `find_tickets` and a `stop_ticket` turn.

### Q2. Move addressing and sending out of the Discord messenger

- [ ] **What is inside.** Configuration reads (124-140), addressing (`isOpened`, `isPivotThread`, `isAddressed`, `toTrigger`, `inScope`, `isOwn`, 142-195: round 1's P4 planned `addressing.ts` and landed only the receiver and paging), the chunked send with its landed-chunk lookup (`findOwnChunks` 200, `send` 240-271), and the extension literal (`openThread`, `references`, `context`, `homeThread`).
- [ ] **Split.** `addressing.ts` exports `createAddressing({ config, transport, topChannels, watched, freeResponse, openedThreads, botMessageIds, botUserId: () => string | undefined })` returning the six functions. `send.ts` exports `createSend({ transport, now, nonceWindowMs, maxPerThread, replyTarget, botMessageIds, sentIds, botUserId })` returning `send`, with `findOwnChunks` private to it. The `Map`s and `Set`s stay created in `createDiscordMessenger` and are passed by reference, so the closure still owns the state (Appendix B).
- [ ] **Seam.** `botUserId` is written by the receiver's `connected` callback; both new modules read it through the getter, never a copy.
- [ ] **Risk.** The reply target is set by the receiver and cleared by `send`; a split that copies the `Map` loses the reply. Pin: a reply-to-the-person's-message test across `addressed` then `send`.
- [ ] **Covering tests.** `extension.test.ts`, `send-retry.test.ts`, `split-send.test.ts`, `catch-up.test.ts`; `packages/e2e/test/messenger/*.test.ts`.
- [ ] **Verify.** `verify-pivot` lanes: hello, an unaddressed message, a reply to Pivot, a result over 2,000 characters, a crash during a long send (no chunk twice).

### Q3. Split the receiver's start

- [ ] **What is inside.** `start` (61-203) holds the ingest queue (`enqueue`, `ingest`, `acknowledge`), catch-up (`markBehind`, `catchUpChannel`, `catchUp`), the transport connection and its state handler, and the first-start seeding (186-195). `health` and `whenIdle` sit beside it.
- [ ] **Split.** `catch-up.ts` exports `createCatchUp({ transport, source, topChannels, maxPerThread, retryMs, schedule, now, cursor, behind, retries, isActive, enqueue, ingest, cursors, markCaughtUp })` returning `catchUp` and `markBehind`. `seedChannels(cursors, source, topChannels, transport)` becomes a plain function in the same file (it reads no state). `ingest` and `acknowledge` stay in `start`: they close over `receive`, `active` and `open`.
- [ ] **Seam.** `cursor`, `behind` and `retries` (written by `markBehind`, awaited by `whenIdle`) are passed by reference; `active`, a `let` in `start`, is read through `isActive()`; `catchUpAt` is written through `markCaughtUp(at)` so `health()` keeps reading one variable. `ingest` calls `markBehind` and catch-up calls `ingest`: build `createCatchUp` first and hand `ingest` to it as a function that reads the `markBehind` it returned, so neither side holds a stale copy.
- [ ] **Risk.** The order guarantee (catch-up before live, CP-D3 and CP-D4) lives in `enqueue`; the extracted catch-up must schedule through the same `enqueue`, never call `ingest` directly from a timer.
- [ ] **Covering tests.** `catch-up.test.ts`, `extension.test.ts`, `definition.test.ts`; e2e `recovery/*catchup*` kill tests (`PIVOT_KILL_SET=all`).
- [ ] **Verify.** `verify-pivot`: stop the host, post two messages, restart; both get an ack in order.

### Q4. Split the supervisor's restart policy and stop paths

- [ ] **What is inside.** `launch` (160) with the child-message router, `exited` (206) with the restart policy (config exit, failed-boot count, backoff), three copies of "wait for an answer or the grace period, then SIGKILL" (`release` 248 waits for `released`, `ensureGone` 263 and `stopChild` 270 for the exit), `swap` (283), the change gate (`requestedSwap` 326, `apply` 349) and `reload` (340).
- [ ] **Split.** `supervisor-restart.ts` exports a pure `restartDecision({ code, ready, failedBoots })` returning `{ kind: "wait-for-change", reason } | { kind: "restart", delayMs }`; `exited` keeps the state writes and the logging. `supervisor-stop.ts` exports `settlesWithin(promise, ms, delay)` (true when `promise` settles first): `stopChild` and `ensureGone` pass `child.exited`, `release` passes `entry.released`, and each keeps its own SIGKILL and log line. `launch`, `swap` and `apply` stay: they share `running`, `next`, `generation` and `work`.
- [ ] **Seam.** Two fixed lists name the supervisor's files, and both take the new files in the same PR: check:deps B12's `SUPERVISOR_FILES` in `scripts/check-deps.ts` (supervisor files import only `node:*` and each other), and `SUPERVISOR_OWN_FILES` in `supervisor.ts` itself, which tells a change to the supervisor's own code (logged as needing a supervisor restart) from a core change (a child swap). A file missing from the second list is swapped silently while the supervisor keeps running the old code. No test pins that list today: add one that it covers every file `supervisor-cli.ts` imports, transitively.
- [ ] **Risk.** The swap's ordering (prepare, hold, release, then `go`) is the database hand-over; Q4 moves no line of `swap`.
- [ ] **Covering tests.** `supervisor.test.ts` (fake children and clock), `supervisor-tailnet.test.ts`, `extension-reload.test.ts`; a new table test for `restartDecision` (config exit 78, the third failed boot, each backoff step).
- [ ] **Verify.** `verify-environments` `deploy-sandbox.sh all`; `verify-pivot` under `PIVOT_VERIFY_SUPERVISOR=1`: a settings change swaps the process and the next hello gets a result.

### Q5. Move Main's settings and the sources out of createPivotCore

- [ ] **What is inside.** The built-in Executor setup (117-129), the Chord facet (140-162), Main's settings (`sameModel`, `applyMainSettings`, `applyMainPrompt`, `reconcileRoot`, `reconfigure`, 164-223), and `open` (225-485): composition preflight (226-249), Harness open and root (251-284), the `Runtime` literal (290-357), handle and sweeper teardown (361-389), the source context (391-409), messengers, watchdogs and `restartSources` (411-462), and `close` (464-484).
- [ ] **Split.** `main-settings.ts` exports `createMainSettings(options, current)` returning `reconcileRoot`, `applyMainSettings`, `applyMainPrompt` and `reconfigure`. `core-facet.ts` exports `createCoreFacet({ shared, mainExtension, extensions, builtin })`. `open-preflight.ts` exports `checkComposition(table, options, registry)` and `mainBundleOf(registry, mainExtension, names)`. `sources.ts` exports `createSources({ runtime, api, guarded, options, flags, closed })` returning `start`, `restart` and `stop` (handles, `contextFor`, `startMessengers`, watchdogs, the `restarting` chain). `open` keeps the Harness, the `Runtime` literal and its `lock`, recovery start-up and `close`.
- [ ] **Seam.** `options` is mutated by `reconfigure` and read live by ticket tasks; the new modules take the same object, never a copy. `shared.current` is set in `open` only.
- [ ] **Risk.** `lock` is a modelled period step (`verify-ticket-periods` covers "the lock function in runtime.ts"): it does not move. Close and reload ordering (stop sweeper, stop extensions, close harness, await `closed`; a reload during close) is pinned by `open-rollback.test.ts`, `restart-sources.test.ts` and `start-stop-gap.test.ts`; add a pin that a reload racing `close` leaves no handle running before the move.
- [ ] **Covering tests.** The whole core suite, notably `open-rollback.test.ts`, `lock-order.test.ts`, `restart-sources.test.ts`, `main-agent-entry.test.ts`, `start-stop-gap.test.ts`, `recovery/recovery-points.test.ts`; `verification/ticket-periods/run.sh` and `sync-check.sh` (Java from Homebrew's `openjdk@21`, Appendix C).
- [ ] **Verify.** `verify-pivot`: hello; a restart and a crash during a Ticket; a model change and a prompt-file change reaching the next turn; a supervised extension reload.

### Q6. Split deliver's commit into named steps

- [ ] **What is inside.** Ownership and attach preflight before the lock (112-137), one commit in a wait loop (143-263) whose body reads every table first, then either records a live delivery on the open period (190-209) or creates the resume period (210-235), then records the Trigger's delivery, Disposition and attached Thread (237-253); the post-commit event and hand-off (265-278).
- [ ] **Split.** In `deliver.ts` (no new file: `deliver.ts` is a covered period file and its helpers belong with it): `attachPreflight(rt, stored, ticketId, primary)` returning `{ pointsAtTicket, attachable }`; `applyLiveDelivery(state, input, text, triggerKey, primary, now)` returning `{ answered }` with no I/O; `createResumePeriod(tx, rt, latest, lane, trigger, primary, text, periodCount)` returning the task id; `recordDelivery(tx, trigger, ticketId, kind, attach, thread, latest, primary, now)`. The commit callback keeps the read phase and calls them in the same order, so reads still precede the first write.
- [ ] **Seam.** All four take the commit's `tx` or its loaded documents; none commits on its own.
- [ ] **Risk.** The TLA+ model's `DeliverLive`, `DeliverResume`, `DriveCheck`, `DriveCall` and `DeliverRelease` anchor on `deliver` and `driveDeliveries`: run `verification/ticket-periods/run.sh` and `sync-check.sh`, and move the skill's anchors in the same PR if a step's text moves.
- [ ] **Covering tests.** `follow-deliver.test.ts`, `follow-resume.test.ts`, `follow-attach.test.ts`, `follow-stopped.test.ts`, `receive-deliver-to.test.ts`, `builtin-deliver.test.ts`, the attention answer tests, `recovery/*` deliver kill points.
- [ ] **Verify.** `verify-ticket-periods`; `verify-pivot`: a follow-up in a live Ticket's thread, a Resume of a Completed Ticket, an attach from another thread, a deliver to a Stopped Ticket (refused).
