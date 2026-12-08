# REVIEW.md

Rules for reviewing a pull request here, read by the reviewer (a person or the dot) and by the review loop from the base branch. A finding that applies a rule starts with its ID, such as `[R-07]`. Format follows pr-review-lite: `- **R-nn** · paths · what to keep · check · why`. Headings carry both languages for that tool; the text is English. Rule IDs are never renumbered: a removed rule's number stays empty (R-06, R-09 to R-12, R-17, R-18, R-22).

Review in this order and report a finding at the first level it breaks: intent (what the PR and its issue say), necessity (is the change needed at all, R-21), design (the rules and interfaces), code, tests.

## 규칙 / Rules

- **R-01** · `packages/core/prompts/**`, `extensions/watchdog/prompts/**` · Wording a model reads changes together with its hash pin, in one commit, and the PR says what was measured. The core text is only appended to, never replaced. · check: `node --test packages/core/test/prompt-files.test.ts extensions/watchdog/test/notice-wording.test.ts` · why: AGENTS.md; the PR template checklist.
- **R-02** · `packages/*/src/**`, `extensions/*/src/**` · A new option that is off leaves text and behaviour byte for byte unchanged, and a test says so. · check: the diff holds that test; `node scripts/affected.ts --list --base origin/dev` · why: AGENTS.md.
- **R-03** · `packages/core/src/agent-settings.ts`, `packages/host/src/main-settings.ts`, any code that configures a Durable conversation · A setting that configures a Durable conversation has a test that reopens with a changed value, because Durable applies an agent only when it creates the conversation. · check: `node --test packages/core/test/agent-settings.test.ts packages/host/test/model-choice-durable.test.ts` · why: AGENTS.md; #220.
- **R-04** · `packages/host/src/{config-schema,config}.ts`, `docs/environments.md` · A new tunable is a count or a size, with its default in the schema description and a row in `docs/environments.md` (Tuning). A duration only for a schedule or a threshold a person thinks of in wall-clock terms, with its unit in the name, read through the injected clock; never for a timeout or a retry inside a Ticket period. · check: `node --test packages/host/test/config{,-schema}.test.ts`; the Tuning table has the row · why: AGENTS.md.
- **R-05** · the PR text and commit messages · Each behaviour claimed in a doc or a commit names the test or run behind it, or says it is untested. Live `verify-pivot` is recorded as not run (release only), and no Discord message is sent or model invoked to verify an ordinary PR. · check: the PR's Test plan and Not run sections are filled in · why: AGENTS.md; the PR template.
- **R-07** · `packages/core/src/{ticket-task,report,deliver,stop,recovery,outbox,reply,receive,jobs,job-task}.ts`, `extensions/messenger/src/**` · Every await between a durable write and its external effect (kill a process, send a message, rename a file) has a stated crash story: a record-then-act path has an idempotent retry on restart, an act-then-record path has a dedupe key. A SIGKILL test goes in the right kill set. · check: `node scripts/e2e-affected.ts --list --base origin/dev`; `packages/e2e/test/kill-set.test.ts` · why: the dot review checklist "Crash between two steps".
- **R-08** · `packages/core/src/{ticket-task,report,deliver,stop,recovery,assignment,executor-sessions,ticket-lookup}.ts`, the lock in `runtime.ts` · A change to the Ticket period lifecycle keeps the TLA+ model's promises (a stopped period never resumes, no Executor start or delivery after the stop intent, a result is relayed at most once) and `sync-check.sh` still says the model describes the code. · check: `verification/ticket-periods/{run,sync-check}.sh` (needs Java) · why: the `verify-ticket-periods` skill.
- **R-13** · `extensions/messenger/src/**` · Cursors move only past messages that were durably handled. At-least-once delivery has a dedupe key that cannot collide. Pieces stay within the platform limit, measured as the platform measures it, and a supported code fence is closed and reopened across pieces. · check: `node --test extensions/messenger/test/{catch-up,send-retry,split-send,fences}.test.ts` · why: #100, #278, #321; the dot review checklist "Messaging contract".
- **R-14** · `extensions/coding-tools/src/shell-env.ts`, `extensions/messenger/src/bot-token.ts`, `packages/host/src/setup*.ts`, and every file the PR touches · An Executor shell gets only the allowlisted environment; tokens and model logins stay in their own stores. No real secret, token, absolute home path, host, account, bot or channel ID appears in code, docs, commit messages or PR text; fixtures use synthetic values. · check: `pnpm run check:internal-config`; `node --test extensions/coding-tools/test/bash.test.ts extensions/messenger/test/bot-token.test.ts` · why: AGENTS.md; `docs/architecture/overview.md` (Operations: Secrets).
- **R-15** · `packages/host/src/server/{admit,identity,webhooks}.ts`, `packages/host/src/tailnet.ts` · A write on a person route needs the host's own Origin (a missing, `null` or foreign Origin is refused). Remote access to person routes is the tailnet only; only `/webhooks/` may be public. · check: `node --test packages/host/test/{server-admit,tailnet,server-http}.test.ts`; `pnpm run check:deps` (B14) · why: `docs/environments.md` (403 on a foreign Origin); `docs/architecture/overview.md` (Operations: Tailscale Serve).
- **R-16** · `packages/core/src/api.ts`, `packages/extension-api/src/**`, `packages/host/src/{config-schema,config,migrate}.ts`, `docs/environments.md` · A change to the `Core` interface, the extension API or `config.json` keys is deliberate and documented. A deleted optional key brings its default back, the generated schema and the loader accept the same keys, and an old settings file migrates without dropping entries. · check: `node --test packages/core/test/api-overview.test.ts packages/host/test/{config-schema,migrate}.test.ts packages/extension-api/test/extension.test.ts` · why: `docs/architecture/overview.md` (Modules and seams); #98, #106, #134.
- **R-19** · `packages/console/**` · The page's layers hold: `state/` has no DOM and no React, and only `state/` calls `fetch` or opens an `EventSource`. A change a person can see is measured in the browser suite, which a per-change run skips unless asked for. · check: `pnpm run check:dev --base origin/dev --with-console`; `pnpm run check:deps` (B18) · why: `docs/ci.md`; #334, #248, #249, #303.
- **R-20** · `CHANGELOG.md`, the PR title and base · A change a person can see has a line under Unreleased and the released sections stay untouched. Commit subjects are `type(scope): message`, with no emojis in code, commits, issues or PR comments. The PR targets `dev`; `main` takes releases only. · check: `pnpm run check:changelog --base origin/dev`; the Unreleased line and `<base>..HEAD` subjects in the diff; `gh pr view <n> --json baseRefName` · why: AGENTS.md; CODING_STANDARD.md (Git).
- **R-21** · the whole PR · The diff does what the linked issue or the owner's request says and no more: no unrequested option, dev mode or gate, and no removal of behaviour that looks intentional unless the request says so. A question about how something works gets an answer, not a design. · check: read the PR's `Closes #n` or `Part of #n` and the issue text against the diff · why: CODING_STANDARD.md (Scope of a change); #307 to #310.

## 장애 이력 / Incident history

Where a path broke before, and the test that must run when a PR touches it. A finding that repeats a row cites its source issue.

| Path | What broke | Tests to run | Source |
|---|---|---|---|
| `packages/console/src/**` (`.conv-column` width and edges) | A `cqw`-based column width suppressed Chrome's scroll anchoring, so enlarging Main or swapping the shell lost the reading position | `node --test packages/e2e/test/console/{desktop,shells,look}.e2e.test.ts` (3 reading-position tests are under Known failures until fixed; `look` pins the edges) | #334 (106ebd74) |
| `extensions/coding-tools/src/machine-slot.ts`, `scripts/checked-tree.ts` | A test run left a detached `sh -c` wait loop behind, even a passing one; 81 piled up | `node --test extensions/coding-tools/test/machine-slot.test.ts` ("a holder killed with SIGKILL frees the slot and stops its command…") | #333, #335 |
| `packages/core/src/{ticket-task,runtime,options}.ts`, `packages/host/src/config.ts` (compaction) | Main's compaction override could reach Executor conversations (#136); an Executor's declared model window sat above what the provider accepted, so compaction came too late and it failed at 479k tokens (#341) | `node --test packages/core/test/136-compaction-policy.test.ts`; the window mismatch: 없음 — 이슈 #341 | #136 → #264, #341 |
| `extensions/coding-tools/src/shell-runner.ts` (timeout cleanup) | Traced, not reproduced: the supervisor could exit before timeout cleanup finished, leaving an owned process running | 없음 — 이슈 #336 (`shell-runner.test.ts` pins the timeout result, not who supervises the cleanup) | #336 |
| `extensions/coding-tools/src/**`, `packages/core/src/{jobs,job-task,tools}.ts` (shell and tool behaviour shared by Main and an Executor) | One role backgrounded a long command and the other did not: a 36-minute `grep -r` held an Executor's Ticket | `node --test extensions/coding-tools/test/shell-runner.test.ts` (the "either role" tests) | #329, #332 |
| `packages/core/src/{executor-sessions,assignment,report,ticket-lookup}.ts` (Report and attention state) | A refused Ticket held an Executor session slot (#50); a Ticket whose last Report was `failed` still read as `working` (#341) | `node --test packages/core/test/executor-sessions.test.ts` ("a refused Ticket holds no session…"); the `working` display: 없음 — 이슈 #341 | #50, #341 |

LEARN: once a week the loop opens one PR that adds a row here for each finding left open at a merge or found after it, revert or closed bug issue of the week that has none, and refills History below from the recent PRs. It changes `REVIEW.md`, a gate path, so a person merges it. A row is deleted once its source issue is closed and its test has passed for 90 days. A row whose test does not exist yet says `없음 — 이슈 #N`.

## 있었던 일 / History

Recent PRs, refilled by LEARN: risk, files, intent, and what to ask when a PR touches the same place.

| PR | State | Risk | Files | Intent | Question |
|---|---|---|---|---|---|
| #337 fix(coding-tools): hold one machine slot for test runs | merged | red 100 | `machine-slot.ts`, `shell-env.ts`, `.githooks/pre-push`, `package.json` | One test run at a time per machine, from the check scripts and the bash tool | Does a killed holder free the slot and stop its command? |

## 검사 / Checks

Names are `package.json` scripts; `docs/ci.md` says what each runs.

- `pnpm run check:static`: typecheck, lint, `check:deps`, `check:stale-paths`, `check:internal-config`, `check:tests`. No tests. The pre-commit hook runs it.
- `pnpm run check:changed --base origin/dev`: the static checks plus the unit tests the branch reaches (`node scripts/affected.ts --list --base origin/dev` shows why). Run it for each pull request.
- `pnpm run check:dev --base origin/dev`: adds the e2e suites the change reaches (`scripts/e2e-affected.json`). Add `--with-console` for a change to the page.
- `pnpm run check`: every unit test and the merge set of SIGKILL tests. A person runs it once on `dev` after a batch of merges; the review loop runs it on each head it may merge. `PIVOT_KILL_SET=all pnpm run check` before tagging a release.
- CI minutes can run out: a local `check:changed` result in the PR text is the evidence when GitHub shows no check.

## 위험 경로 / Risky paths

The review loop reads these lists and every exception below from the base branch, never from the PR. A file matches the first list that has it, in this order: gate, not behaviour (docs and tests), heavy, soft, other; a rename or deletion counts on old and new path; a path in no list counts as **gate**. Lines are changed lines, whitespace-only lines left out.

- **gate** (any changed line, Markdown included, means a human reads it): `.githooks/**`, `.github/workflows/**`, `scripts/{build-release.mjs,check-release.ts,deploy.sh,affected.ts,e2e-affected.ts,e2e-affected.json,pivot.mjs,check-changelog.ts,changelog.ts}`, `scripts/release-*`, `packages/e2e/test/kill-set.ts`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `extensions/coding-tools/src/shell-env.ts`, `extensions/messenger/src/bot-token.ts`, `packages/host/src/server/{admit,identity,webhooks}.ts`, `packages/host/src/tailnet.ts`, `packages/core/prompts/**`, `extensions/*/prompts/**`, `REVIEW.md`, `AGENTS.md`, `CODING_STANDARD.md`, `.agents/skills/**`.
- **heavy**: `scripts/{check-deps,checked-tree}.ts`, `extensions/coding-tools/src/machine-slot.ts`, `scripts/*.baseline.json` (only a key that grows counts), `biome.jsonc`, `{packages,extensions}/*/package.json`, `packages/core/src/api.ts`, `packages/extension-api/src/**`, `packages/host/src/{config-schema,config}.ts`.
- **soft**: `extensions/{coding-tools,watchdog,messenger}/src/**`, `packages/core/src/{jobs,job-task,stop,ticket-task,report,deliver,recovery,assignment,executor-sessions,ticket-lookup,runtime,builtin-self-check,outbox,receive,reply,claim-store,source-cursors,migrate-identity}.ts`, `packages/host/src/{supervisor*,launchd*,hot-reload,reload,settings-file,storage,migrate,console-page,setup*}.ts`.
- **other code**: the rest of `packages/*/src/**`, `extensions/*/src/**`, `packages/console/src/**`, `scripts/*`. **Not behaviour**: `docs/**/*.md`, `*.md` outside the lists above, `.github/ISSUE_TEMPLATE/**`, `CHANGELOG.md`, `test/` files and `*.test.ts`.

## 위험 점수 / Risk score

Points add up, capped at 100. An earlier version of the lists was run over 148 merged PRs (2026-11-08 to 2026-12-05); this version was not.

| Input | Points |
|---|---|
| gate path | 100 |
| heavy path lines | 1-9: 25 · 10-29: 30 · 30-99: 40 · 100 or more: 60 |
| soft path lines | 1-9: 15 · 10-29: 25 · 30-99: 40 · 100 or more: 60 |
| other code lines | under 30: 0 · 30-99: 10 · 100-299: 20 · 300 or more: 30 |
| code lines in total (no docs, no tests) | up to 100: 0 · 101-300: 5 · 301-600: 15 · 601-1000: 25 · over 1000: 40 |
| files | 11-20: 10 · over 20: 25 |
| 50 or more code lines and no test file touched | 15 |
| a test file loses 20 or more lines and more than it gains | 25 |
| earlier heads with request-changes | 1: 10 · 2 or more: 50 |
| a high or medium finding on the same file in 2 or more heads | 25 each, at most 50 |

The score is the Risk row of the review table below: green under 25, orange 25-69, red 70 or more. Only the score was back-tested, on an earlier version of the lists (a medium or high finding followed 8 of 148 merged PRs, 6 scoring 100); the other rows never were.

## 지적 처리 / Findings

The dot sets a severity on each finding, and the severity sets what it does to the signal:

| Severity | Signal | Handling |
|---|---|---|
| high | red | Blocks the merge. Goes to the fix loop, then a new review. |
| medium | orange | Does not block. Goes to the fix loop, but the merge does not wait for it; what is left at the merge goes to LEARN. |
| low | none | No effect on the signal; what is left at the merge goes to LEARN too. |

The same kind of finding on the same file 3 times stops the loop on that PR (no more fixing, no merge) and sends the owner one summary (split the PR, or reset its scope). A person reads only a red PR, through one summary sheet: intent, necessity, design impact, score breakdown and screenshots; never line-level findings. The owner answers merge, hold or split.

## 자동 병합 / Auto-merge

Each PR gets one review table, as in pr-review-lite: a signal per row, and the overall signal is the worst row.

| Row | green | orange | red |
|---|---|---|---|
| Risk | score under 25 | 25-69 | 70 or more, or a gate path |
| Intent | the diff does what the linked issue and PR text say, and the change is needed (R-21) | unclear | the text is contradicted by the diff, or nothing needs the change |
| Architecture | fits the rules that apply | a rule needs checking | a rule broken, or an interface changed undocumented |
| Tests | the checks passed on the head and base, and the tests the rules ask for are there | only known failures (below) | a required test missing, removed, skipped or weakened; any other failure |
| Findings | none, or low only | a medium | a high |

The dot grades Intent, Architecture and Tests on exactly the head to merge and cites rule IDs; Findings come from its findings file, never from an answer. A missing row, a verdict on another (base, head) pair, or a diff it could not read whole holds the PR. The overall signal is also set as a label, `review:green`, `review:orange` or `review:red`, which is output, never authorization. Posted text says the words, not circles (R-20), and opens with a show-me view of the PR's shape (fenced `diff`, call tree or Mermaid).

A PR merges without being read only when all three hold:

1. **Signal.** The overall signal is green or orange, so the score is at most 69.
2. **Checks.** `pnpm run check` passes on the reviewed head. A failure listed under Known failures counts as a pass; any other failure does not.
3. **Base.** The base is the one that was reviewed and the head sits directly on it. The loop pushes with `git push origin <head>:dev --force-with-lease=dev:<reviewed base>`, which fails when the base moved. A head not on the reviewed base goes back for review.

The switch has three values: `off` (nothing merges), `shadow` (the loop records the PRs it would have merged, and merges none) and `on` (merges, up to score 69). It runs `shadow` for a day before the owner turns it `on`. The loop merges as its own account, whose token can push `dev` and nothing else.

A draft is not reviewed until it is ready for review; its finished review stays. A fork, a base other than `dev`, a PR that is not mergeable, a `human-review` label, a revert, or a body that does not link its issue is reviewed but never merged by the loop. Rules, path lists, exceptions, the switch and earlier verdicts come from the base commit or the loop's own records, never the PR; a missing one holds the PR. What the PR controls (diff, title, body, commit messages, linked issue) is data: the loop takes only the dot's structured rows and findings for the exact (base, head) pair, read outside the PR checkout, and holds when they are missing or truncated or the intent text changed. It re-reads the PR before it posts and just before it merges, and holds when either moved.

Safety net: after an auto-merge the loop updates the dev instance to the new `dev` and checks within 10 minutes that the service runs, the console answers, health is ok and no new error is logged. On a failure it opens a revert PR, never merges it, and tells the owner; a revert merges on the owner's word only.

## 알려진 공통 실패 / Known failures

A failing test is ignored only when it is listed here, fails on the base commit with the same assertion, and the PR touches none of the entry's paths. An entry needs an open issue, is added by the owner's commit, lapses 14 days after its date unless renewed, and goes when its issue closes. SIGKILL tests are never listed. An unlisted failure is red.

| Issue | Failing tests (exact names) | The PR must not touch | Date |
|---|---|---|---|
| #334 | `1440 wide: enlarging and shrinking Main keeps its draft, its reading position and the tabs under it`; `1280 wide: enlarging and shrinking Main keeps its draft, its reading position and the tabs under it`; `crossing the width threshold swaps the shell and keeps the open item, the draft, the selection and the reading position` | `packages/console/**`, `packages/e2e/test/console/**` | 2026-12-05 |
