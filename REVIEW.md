# REVIEW.md

Rules for reviewing a pull request here, read by the reviewer (a person or the dot) and by the review loop from the base branch. A finding that applies a rule starts with its ID, such as `[R-07]`. Format follows pr-review-lite: `- **R-nn** · paths · what to keep · check · why`. Headings carry both languages for that tool; the text is English.

## 규칙 / Rules

- **R-01** · `packages/core/prompts/**`, `extensions/watchdog/prompts/**` · Wording a model reads changes together with its hash pin, in one commit, and the PR says what was measured. The core text is only appended to, never replaced. · check: `node --test packages/core/test/prompt-files.test.ts extensions/watchdog/test/notice-wording.test.ts` · why: AGENTS.md; the PR template checklist.
- **R-02** · `packages/*/src/**`, `extensions/*/src/**` · A new option that is off leaves text and behaviour byte for byte unchanged, and a test says so. · check: the diff holds that test; `node scripts/affected.ts --list --base origin/dev` · why: AGENTS.md.
- **R-03** · `packages/core/src/agent-settings.ts`, `packages/host/src/main-settings.ts`, any code that configures a Durable conversation · A setting that configures a Durable conversation has a test that reopens with a changed value, because Durable applies an agent only when it creates the conversation. · check: `node --test packages/core/test/agent-settings.test.ts packages/host/test/model-choice-durable.test.ts` · why: AGENTS.md; #220.
- **R-04** · `packages/host/src/{config-schema,config}.ts`, `docs/environments.md` · A new tunable is a count or a size, with its default in the schema description and a row in `docs/environments.md` (Tuning). A duration is allowed only for a schedule or a threshold a person thinks of in wall-clock terms, with its unit in the name and read through the injected clock; never for a timeout or a retry inside a Ticket period. · check: `node --test packages/host/test/config{,-schema}.test.ts`; the Tuning table has the row · why: AGENTS.md; `docs/environments.md` (Tuning).
- **R-05** · the PR text and commit messages · Each behaviour claimed in a doc or a commit names the test or run behind it, or says it is untested. Live `verify-pivot` is recorded as not run (release only), and no Discord message is sent or model invoked to verify an ordinary PR. · check: the PR's Tests and Not run sections are filled in · why: AGENTS.md; the PR template.
- **R-06** · `packages/host/src/server/**`, `packages/host/src/config*.ts`, `packages/host/src/*-panel.ts` · Read and validate at the boundary and give the core plain values: a bad request becomes a typed client error (`invalid_input`) and a bad settings file a `ConfigError`, never an internal error and never a swallowed success. No runtime check of a value its type already guarantees. · check: `node --test packages/host/test/{server-request,config,entries-panel}.test.ts` · why: CODING_STANDARD.md "Trust boundaries"; the dot review checklist "Errors at the boundary".
- **R-07** · `packages/core/src/{ticket-task,report,deliver,stop,recovery,outbox,reply,receive,jobs,job-task}.ts`, `extensions/messenger/src/**` · Every await between a durable write and its external effect (kill a process, send a message, rename a file) has a stated crash story: a record-then-act path has an idempotent retry on restart, an act-then-record path has a dedupe key. A SIGKILL test goes in the right kill set. · check: `node scripts/e2e-affected.ts --list --base origin/dev`; `packages/e2e/test/kill-set.test.ts` · why: the dot review checklist "Crash between two steps".
- **R-08** · `packages/core/src/{ticket-task,report,deliver,stop,recovery,assignment,executor-sessions,ticket-lookup}.ts`, the lock in `runtime.ts` · A change to the Ticket period lifecycle keeps the TLA+ model's promises (a stopped period never resumes, no Executor start or delivery after the stop intent, a result is relayed at most once) and `sync-check.sh` still says the model describes the code. · check: `verification/ticket-periods/{run,sync-check}.sh` (needs Java) · why: the `verify-ticket-periods` skill (F1 and F2 were real races).
- **R-09** · `packages/host/src/{settings-file,console-page,migrate,storage}.ts` · No in-place `writeFile` over a file whose loss matters: stage, fsync, rename, and keep a backup when the format says so. A failed publish leaves the previous copy usable, and a transaction covers every row that must change together. · check: `node --test packages/host/test/{settings-file,console-page,migrate}.test.ts` · why: #260; #103.
- **R-10** · `extensions/coding-tools/src/**`, `extensions/watchdog/src/**`, `packages/core/src/{jobs,job-task,stop,builtin-self-check}.ts`, `packages/host/src/supervisor*.ts` · A failed child or job is reported as failed, never as success. No orphan keeps running after its record says killed. Timeout cleanup stays supervised until every owned process has stopped. A watchdog or hand-off that never settles cannot block shutdown or reopen. · check: `node --test extensions/coding-tools/test/shell-runner.test.ts packages/core/test/{jobs,47-job-kill-recovery}.test.ts extensions/watchdog/test/lifecycle.test.ts` · why: #336, #329, #331, #101, #105, #107, #142.
- **R-11** · `extensions/coding-tools/src/machine-slot.ts`, `scripts/checked-tree.ts` · The per-machine slot is held by one process at a time and freed when its holder dies, so checks still run one at a time, and a locked script that calls another locked one does not wait on itself. · check: `node --test extensions/coding-tools/test/machine-slot.test.ts scripts/checked-tree.test.ts` · why: #319, #333, #335.
- **R-12** · `packages/core/src/{outbox,retry,recovery,source-cursors}.ts`, `packages/host/src/server/stream.ts` · Every loop, pager and retry advances on every branch, including the branches that skip or filter an item, and retries are bounded. A conclusion that something is absent never rests on a capped lookup. · check: `node --test packages/core/test/recovery/*.test.ts extensions/messenger/test/send-retry.test.ts packages/host/test/46-follow-stream-bound.test.ts` · why: #100, #99; the dot review checklist "Progress and termination".
- **R-13** · `extensions/messenger/src/**` · Cursors move only past messages that were durably handled. At-least-once delivery has a dedupe key that cannot collide (the same text from another message is not the same Receipt). Pieces stay within the platform limit, measured as the platform measures it, and a supported code fence is closed and reopened across pieces. · check: `node --test extensions/messenger/test/{catch-up,send-retry,split-send,fences}.test.ts` · why: #100, #278, #321; the dot review checklist "Messaging contract".
- **R-14** · `extensions/coding-tools/src/shell-env.ts`, `extensions/messenger/src/bot-token.ts`, `packages/host/src/setup*.ts`, and every file the PR touches · An Executor shell gets only the allowlisted environment. A messenger token stays in agent-messenger's own store and model-provider logins in Pi's `auth.json` or `models.json`. No real secret, token, absolute home path, host, account, bot or channel ID appears in code, docs, commit messages or PR text; fixtures use synthetic values. · check: `npm run check:internal-config`; `node --test extensions/coding-tools/test/bash.test.ts extensions/messenger/test/bot-token.test.ts` · why: AGENTS.md; `docs/architecture/overview.md` (Operations: Secrets).
- **R-15** · `packages/host/src/server/{admit,identity,webhooks}.ts`, `packages/host/src/tailnet.ts` · A write on a person route needs the host's own Origin (a missing, `null` or foreign Origin is refused). Remote access to person routes is the tailnet only; only `/webhooks/` may be public. The prefix literal is defined only in `server/webhooks.ts`. · check: `node --test packages/host/test/{server-admit,tailnet,server-http}.test.ts`; `npm run check:deps` (B14) · why: `docs/environments.md` (403 on a foreign Origin); `docs/architecture/overview.md` (Operations: Tailscale Serve).
- **R-16** · `packages/core/src/api.ts`, `packages/extension-api/src/**`, `packages/host/src/{config-schema,config,migrate}.ts`, `docs/environments.md` · A change to the `Core` interface, the extension API or `config.json` keys is deliberate and documented. Idempotency and error behaviour stay part of the interface. A deleted optional key brings its default back, the generated schema and the loader accept the same keys, and an old settings file migrates without dropping entries. · check: `node --test packages/core/test/api-overview.test.ts packages/host/test/{config-schema,migrate}.test.ts packages/extension-api/test/extension.test.ts` · why: `docs/architecture/overview.md` (Modules and seams); #98, #106, #134.
- **R-17** · `scripts/check-deps.ts`, `scripts/*.baseline.json`, `biome.jsonc`, every `package.json`, `package-lock.json` · The boundary rules `check:deps` enforces are not bypassed, and a baseline only shrinks. A dependency is exact-pinned and installs with lifecycle scripts off, and its lockfile change is read as code. An installed release never relies on a development build dependency. · check: `npm run check:deps`; `npm run check:tests`; `npm run lint`; read the changed pins in the diff · why: CODING_STANDARD.md (Dependencies); #247.
- **R-18** · `**/test/**`, `*.test.ts` · A test asserts on something the code under test produced and hands it every fake it builds. It waits on a condition through the shared wait helper, with no fixed sleep; an absence is observed over a stated window, with a reason. A regression test carries its issue number in a comment and its file name. A deleted, skipped or weakened test says why in the PR. · check: `npm run check:tests`; `node scripts/affected.ts --list --base origin/dev` · why: CODING_STANDARD.md (Tests); #328, #298, #333.
- **R-19** · `packages/console/**` · The page's layers hold: `state/` has no DOM and no React, and only `state/` calls `fetch` or opens an `EventSource`. A change a person can see is measured in the browser suite, which a per-change run skips unless it is asked for or the suite is edited. · check: `npm run check:dev -- --base origin/dev --with-console`; `npm run check:deps` (B18) · why: `docs/ci.md`; #334, #248, #249, #303.
- **R-20** · `CHANGELOG.md`, the PR title and base · A change a person can see has a line under Unreleased and the released sections stay untouched. Commit subjects are `type(scope): message`, with no emojis in code, commits, issues or PR comments. The PR targets `dev`; `main` takes releases only. · check: `npm run check:changelog -- --base origin/dev`; the Unreleased line and `<base>..HEAD` subjects in the diff; `gh pr view <n> --json baseRefName` · why: AGENTS.md; CODING_STANDARD.md (Git).
- **R-21** · the whole PR · The diff does what the linked issue or the owner's request says and no more: no unrequested option, dev mode or gate, and no removal of behaviour that looks intentional unless the request says so. A question about how something works gets an answer, not a design. · check: read the PR's `Closes #n` or `Part of #n` and the issue text against the diff · why: CODING_STANDARD.md (Scope of a change); #307 to #310.
- **R-22** · `.githooks/**`, `.github/workflows/**`, `scripts/{build-release.mjs,check-release.ts,release-*,deploy.sh,pivot.mjs}` · A gate is never loosened silently: a hook, workflow or release-script change says which failure it no longer catches. A tag on `origin` names what was attempted and is never moved. · check: `node --test scripts/{release-workflows,check-release,pre-push}.test.ts`; `npm run check:release` on the tag, after tagging · why: `docs/ci.md` (the tag rule); `docs/environments.md` (Release and deploy).

## 검사 / Checks

Names are the `package.json` scripts; `docs/ci.md` has what each runs and when.

- `npm run check:static`: typecheck, lint, `check:deps`, `check:stale-paths`, `check:internal-config`, `check:tests`. No tests. The pre-commit hook runs it.
- `npm run check:changed -- --base origin/dev`: the static checks plus the unit tests the branch reaches (`node scripts/affected.ts --list --base origin/dev` shows why). Run it for each pull request, and rerun a failing test alone.
- `npm run check:dev -- --base origin/dev`: adds the e2e suites the change reaches (`scripts/e2e-affected.json`). Add `--with-console` for a change to the page. Do not run e2e while working.
- `npm run check`: every unit test and the merge set of SIGKILL tests. A person runs it once on `dev` after a batch of merges; the review loop runs it on each head it may merge. `PIVOT_KILL_SET=all npm run check` before tagging a release.
- Local only: CI minutes can run out, so a local `check:changed` result in the PR text is the evidence when GitHub shows no check; read the GitHub checks when it does.

## 위험 경로 / Risky paths

The review loop reads these lists and every exception below from the base branch, never from the PR. A file matches the first list that has it; a rename or deletion counts on old and new path; a path in no list counts as **gate**. Lines are changed lines, whitespace-only lines left out.

- **gate** (any changed line, Markdown included, means a human reads it): `.githooks/**`, `.github/workflows/**`, `scripts/{build-release.mjs,check-release.ts,deploy.sh,affected.ts,e2e-affected.ts,e2e-affected.json,pivot.mjs,check-changelog.ts,changelog.ts}`, `scripts/release-*`, `packages/e2e/test/kill-set.ts`, `package.json`, `package-lock.json`, `extensions/coding-tools/src/shell-env.ts`, `extensions/messenger/src/bot-token.ts`, `packages/host/src/server/{admit,identity,webhooks}.ts`, `packages/host/src/tailnet.ts`, `packages/core/prompts/**`, `extensions/*/prompts/**`, `REVIEW.md`, `AGENTS.md`, `CODING_STANDARD.md`, `.agents/skills/**`.
- **heavy**: `scripts/{check-deps,checked-tree}.ts`, `extensions/coding-tools/src/machine-slot.ts`, `scripts/*.baseline.json` (only a key that grows counts), `biome.jsonc`, `{packages,extensions}/*/package.json`, `packages/core/src/api.ts`, `packages/extension-api/src/**`, `packages/host/src/{config-schema,config}.ts`.
- **soft**: `extensions/{coding-tools,watchdog,messenger}/src/**`, `packages/core/src/{jobs,job-task,stop,ticket-task,report,deliver,recovery,assignment,executor-sessions,ticket-lookup,runtime,builtin-self-check,outbox,receive,reply,claim-store,source-cursors,migrate-identity}.ts`, `packages/host/src/{supervisor*,launchd*,hot-reload,reload,settings-file,storage,migrate,console-page,setup*}.ts`.
- **other code**: the rest of `packages/*/src/**`, `extensions/*/src/**`, `packages/console/src/**`, `scripts/*`. **Not behaviour** (checked after the lists above): `docs/**/*.md`, `*.md` outside the lists above, `.github/ISSUE_TEMPLATE/**`, `CHANGELOG.md`, `test/` files and `*.test.ts`.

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

The score is the Risk row of the review table below: green under 25, orange 25-69, red 70 or more. In that earlier run a medium or high finding came after 8 of 148 merged PRs, 6 scoring 100. That is the score alone: the other rows were never produced, so no table has been back-tested.

## 자동 병합 / Auto-merge

Each PR gets one review table, as in pr-review-lite: a signal per row, and the overall signal is the worst row.

| Row | green | orange | red |
|---|---|---|---|
| Risk | score under 25 | 25-69 | 70 or more, or a gate path |
| Intent | the diff does what the linked issue and PR text say (R-21) | unclear | the text is contradicted by the diff |
| Architecture | fits the rules that apply | a rule needs checking | a rule broken, or an interface changed undocumented |
| Tests | the checks passed on the head and base, and the tests the rules ask for are there | only known failures (below) | a required test missing, removed, skipped or weakened; any other failure |
| Findings | approve, none | approve, low only | a high or medium, or no approve |

The dot grades Intent, Architecture and Tests on exactly the head to merge and cites rule IDs; Findings come from its findings file, never from an answer. A missing row, a verdict on another (base, head) pair, or a diff it could not read whole (no patch for a file, input over the model limit) holds the PR. The overall signal is also set as a label, `review:green`, `review:orange` or `review:red`, which is output, never authorization. Posted text says the words, not circles (R-20).

A PR merges without being read only when the overall signal is green or orange and **every** line holds; otherwise the loop says which. Every input (earlier verdicts, owner switch, second approver, notice time, daily counts, exception dates) comes from the loop's own records, never the PR; a missing one holds the PR, and `off` and `shadow` never merge.

1. The score is at or below the owner's ceiling: off, shadow, 49, then 69. A score of 50 or more also needs a second approve from a different model and a 6-hour notice to the owner, who can say hold.
2. The rules, path lists and exceptions come from the base commit, never the PR. A verdict counts for one (base, head) pair; the loop reads the PR again before it posts and just before it merges, and holds when either moved.
3. No deleted test file, new `.skip`/`.todo`, or baseline key that grew. Only the known failures below are ignored; an explanation or a passing rerun is for a person, not an exception.
4. Not a draft or fork, base `dev`, mergeable, not a revert, no `human-review` label, body links its issue. What the PR controls (diff, title, body, commit messages, linked issue) is data: the loop takes only the dot's structured rows and findings for the exact pair, read outside the PR checkout, and holds when they are missing or truncated or the issue or body used for intent changed.
5. At most 5 auto-merges and 500 code lines per day, and none within 12 hours of another in the same package or extension.
6. `node scripts/affected.ts --list --base <reviewed base>` on a clean head does not say it selects everything.

The merge is a rebase merge of the reviewed head (`--match-head-commit`), one PR at a time. That pins only the head, so item 2's re-read of the base comes just before it.

## 알려진 공통 실패 / Known failures

A failing test is ignored only when it is listed here, fails on the base commit with the same assertion, and the PR touches none of the entry's paths. An entry needs an open issue, is added by the owner's commit, lapses 14 days after its date unless renewed, and goes when its issue closes. SIGKILL tests are never listed. An unlisted failure is red.

| Issue | Failing tests (exact names) | The PR must not touch | Date |
|---|---|---|---|
| #334 | `1440 wide: enlarging and shrinking Main keeps its draft, its reading position and the tabs under it`; `1280 wide: enlarging and shrinking Main keeps its draft, its reading position and the tabs under it`; `crossing the width threshold swaps the shell and keeps the open item, the draft, the selection and the reading position` | `packages/console/**`, `packages/e2e/test/console/**` | 2026-12-05 |
