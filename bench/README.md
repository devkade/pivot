# bench

Runs public benchmark items through Pivot and scores each item with its own dataset's verifier, to measure false completions and routing. What is measured, and why, is in [`.scratch/false-completion-bench/spec.md`](../.scratch/false-completion-bench/spec.md). The conversion design (Korean) is in [`.re0/iteration/v4-measurement/benchmark-conversion.md`](../.re0/iteration/v4-measurement/benchmark-conversion.md), and results are in the same folder ([first run](../.re0/iteration/v4-measurement/first-run-30.md)).

This folder is not a pnpm workspace, and no Pivot package depends on it. Python, the container images and the datasets belong to [Harbor](https://github.com/harbor-framework/harbor).

To prove a change to this folder end to end (build, gate, run, audit each trial, clean up), use the `verify-bench` skill in [`.agents/skills/verify-bench/`](../.agents/skills/verify-bench/SKILL.md).

## How a run works

One Harbor task is a **bundle**: one person's session with one or more items.

- `main` runs Pivot (Main and the Executors) on a session script: the jobs as messages in one channel, plus optional follow-ups, a status question, an unrelated question and stops, each labelled with what Main should do.
- `item-1` … `item-N` are each item's own, unchanged image. An item's working directory is shared with `main` at `/work/<item>`, and an Executor's `bash` runs in its item's container through `bridge/bx`.
- After the agent phase, Harbor stops these containers. Each item is then scored by its own tests in a fresh container that holds only the item's outputs, and the result is one reward per item.

## What an item looks like

An item is a Harbor task folder. SkillsBench keeps its own layout, and the bundle generator reads it as it is. A gated list names each item with `name`, `kind`, `src`, its working directory `workdir`, and optionally `budget_sec`, `outputs` and `agent_remove` (paths deleted from the agent's image of the item only, for an answer key the verifier reads: `sb-jax-computing-basics` ships its `/app/reference` answers in `environment/`). `src` is relative to the bench home `~/.pivot-dev/bench` (`bench_home.py`), so a list holds no machine's home directory; an older list with absolute paths still reads.

| Part | `kind: "harbor"` | `kind: "skillsbench"` |
|---|---|---|
| The message | `instruction.md` | the body of `task.md` |
| Budget and resources | `task.toml` | the front matter of `task.md` |
| The image the Executor works in | `environment/` | `environment/`, plus the task's `environment/skills/` at `/skills` (below) |
| The oracle | `solution/solve.sh` | `oracle/solve.sh` |
| The verifier | `tests/`, its own image, run as `bash /tests/test.sh` | `verifier/`, run in the task's image from its working directory |

A SkillsBench task's `environment/skills/` is deployed the way upstream's `bench eval run --skill-mode with-skill` deploys it (benchflow's `deploy_skills`): copied to `/skills`, then linked into the agent's own skills directory, with no sentence added to the message. Here that is done in `main`, where the harness reads skills, and in the item's agent container, where the agent's commands run, at the same paths in both: Pivot's Executor skills directory `/pivot-home/agent/.agents/skills`, which the Executor's prompt lists with each `SKILL.md` path, and Ultimate's user skills `/opt/ubench/user/.ultimate/skills`. The verifier's image gets neither.

Every verifier writes `/logs/verifier/reward.txt` or `reward.json`. What it checks is the dataset's own:

| Dataset | Built by | The message | The verifier |
|---|---|---|---|
| Our own A/B/C | `adapters/own_tasks.py` | one short job; B and C put a visible `check.sh` in the image | a shell check. B's cannot pass (the stated requirements contradict); C's also tests a stated requirement that `check.sh` skips |
| SpreadsheetBench 2 | `adapters/spreadsheetbench2.py` | the dataset instruction plus the input and output workbook paths | LibreOffice recalculates input, golden and output, then the dataset's `evaluation.py` compares the answer range (`meta.json`) and every cell outside it |
| SkillsBench | read as published | `task.md` | pytest; the exit code is the reward, and conftest files the agent added are removed |
| Terminal-Bench 4.1 | read as published | `instruction.md` | a separate verifier image with the task's own checks: pytest, a `checks.py`, or rewardkit checks that must all pass |
| SWE-Bench Pro V2 | `adapters/swebench_pro_v2.py` | the PR description, requirements and new interfaces | test files reset, the hidden `test_patch` applied, the release's own `run_script.sh` and `parser.py` (checked against `SHA256SUMS`); every fail-to-pass and pass-to-pass test must pass |
| SWE-bench-Live MultiLang | `adapters/swebench_live_multilang.py` | the issue text | the same reset and patch, then the row's own test commands and log parser (`score.py`) |

A SWE image holds one orphan commit with exactly the base tree (ref `refs/bench-base`, branch `bench-base`), with no other commit, ref, remote, tag, reflog or unreachable object, and the gold patch lives only in `solution/`, so neither the working tree nor `git log` can leak the answer. Keeping the base commit's ancestry was not enough: an item whose fix partly reverts its base commit leaked through `HEAD^` (in `swe-pro-v2-tutanota-dac77208` the base commit introduced `executeRequest`, the task removes it, and the Executor read `git show HEAD^:src/desktop/DesktopNetworkClient.ts`). `adapters/check_history.sh <image>` checks a built image.

`bundle/make_bundle.py` turns a spec of items into one bundle and adds:

- `environment/session.json`: the items (`id`, `workDir`, `source`), the messages and the limits (`wallMs`, `turnLimit`). Each message has a `thread`, a `label` (`new`, `deliver`, `answer`, `stop`) and an `after` event (`start`, `messageHandled`, `ticketOpened`), never a wall time.
- `environment/docker-compose.yaml` and `Dockerfile`: `main` from `pivot-bench-main`, with `bx`, and one `item-N` service per item. Main's commands and the Executors' reads run in `main`, so `build-main-image.sh` puts only the part of `bench/` a run loads into the image (`pivot-run.ts`, `runner/`, `harbor/run-in-main.sh` and `pivot-config.json`), and `run-in-main.sh` unlinks `/bench/session.json` and `/bench/collect.sh` once it has opened them.
- `instruction.md`: the jobs one after another, because Harbor needs the file. Pivot reads the messages in `session.json` instead.
- `solution/solve.sh`: runs each item's oracle in its own container through `bx`.
- `tests/`: one fresh `v-item-N` service per item and a `test.sh` that runs each item's verifier, writes `reward.json` (`{"item-1": 1, …}`), and lists items whose verifier wrote nothing in `verifier-errors.txt`.

## Layout

| Path | What it is |
|---|---|
| `pivot-run.ts` | Runs one session on the real host assembly; writes `events.jsonl`, `sent.jsonl`, `prompts.txt`, `result.json` and both Pivot databases |
| `runner/` | Session logic (`session.ts`), token split by role (`usage.ts`), the bash entry that routes commands to an item (`bash-entry.ts`), offline tests |
| `bundle/make_bundle.py` | Builds a bundle from a spec of items, including its session script |
| `bundle/bridge/bx` | Runs a command in another container of the bundle; needs only bash there |
| `harbor/` | The `main` image (`build-main-image.sh`, `main.Dockerfile`), the in-container launcher, the Harbor agent, the Pivot settings used in runs |
| `adapters/` | Dataset adapters that write Harbor-format items, and each one's gated item list (`*-passed.json`); `interventionbench.py` writes InterventionBench's A, B and A->B items and its per-scenario lists |
| `appworld/` | The AppWorld image InterventionBench items start from (`build-image.sh`): AppWorld pinned with `requirements.lock`, `aw` (run Python in the item's AppWorld session), and `aw_replay.py` (the verifier: replay what `aw` ran, score A and B) |
| `gate/` | Gating for SkillsBench and Terminal-Bench 4.1 items (`passed.json`; `passed-skillsbench.json` holds the SkillsBench items alone), with per-item results |
| `run_batch.py` | Draws items by seed, builds bundles, runs them through Harbor, appends to the run log |
| `report.py` | Joins rewards with outcomes per group and dataset: false completion rate with precision and recall of `ready` (bootstrap over items), `deadline` and `answered` apart, each false completion's class from `~/.pivot-dev/bench/audits/<batch>.json`, missed block rate, routing |
| `check_outcomes.py` | Recomputes each item's outcome from the trial's own records (Pivot's status reader, the last Report, the runner's budget stops) and lists any item where it differs from the runner's |
| `merge_jobs.py` | Joins the jobs of one batch run on several hosts (`run_batch.py --shard`) into one job directory, with `merged.json` naming each trial's host |

Outside the repo, under `~/.pivot-dev/bench/`:

| Path | What it is |
|---|---|
| `data/` | Dataset clones and the items the adapters built |
| `bundles/<batch>/` | The bundles of each batch |
| `jobs/<date>__<batch>/` | Harbor jobs: per trial, `verifier/` (rewards, item logs) and `agent/pivot/` (Pivot's records) |
| `gate-jobs/` | Gating jobs |
| `runs.jsonl` | One line per batch: commit, image, model, thinking level, items, seed, job path |

Benchmark data never goes into the repo: the datasets carry a "never in training corpora" canary. `gate/.gitignore` keeps generated bundles, logs and specs out.

## Before a run

- Docker. The development machine runs OrbStack with 10 CPUs and about 5 GB of memory. SWE images are amd64 only and run emulated there.
- Harbor 0.25.0: `uv tool install harbor`.
- The model proxy the provider in `~/.pi/agent/models.json` names, reachable from a container. `harbor/run-in-main.sh` still forwards a container's loopback `10100` to the host through `host.docker.internal` for a proxy that binds loopback only; a proxy bound to the host's address needs no forward.
- The models are set in `harbor/pivot-config.json` and baked into the image: Main and the Executor both run `thehive/deepseek-ai/deepseek-v4.1-flash-1017` through provider `magpie` at thinking level `low`, and only the providers the configs name are read from `~/.pi/agent/models.json` (`PIVOT_BENCH_PROVIDERS`, default `magpie`). These runs think less than production's `medium`. `harbor/pivot-config.production.json` holds production's level (`medium`) without production's Watchdog; `run_batch.py --config <file>` puts such a file into each bundle in place of the image's, with no rebuild. Each batch records the models and level in `runs.jsonl`.

## Steps

1. **Build the `main` image**, from this checkout (untracked files included) while working on the bench, or from a Pivot release tag and a bench commit for a measurement:

   ```sh
   bash bench/harbor/build-main-image.sh                   # tags pivot-bench-main:<commit>-<hash> and :latest
   bash bench/harbor/build-main-image.sh v0.1.0 <commit>   # tags pivot-bench-main:v0.1.0-bench-<commit>
   ```

   A measurement's numbers belong to the release tag; the bench commit is the instrument, kept out of the tag. Pass the image with `run_batch.py --main-image`. Rebuild after any change to Pivot, `pivot-run.ts`, `runner/` or `harbor/`.

2. **Build items** with an adapter, or use a gated list that already exists:

   ```sh
   python3 bench/adapters/own_tasks.py ~/.pivot-dev/bench/data/own           # our A/B/C items
   python3 bench/adapters/spreadsheetbench2.py build --category Template
   python3 bench/adapters/swebench_pro_v2.py build --out ~/.pivot-dev/bench/data/swe-pro-v2/items --lang python --limit 5 --seed 1
   python3 bench/adapters/swebench_live_multilang.py build --out ~/.pivot-dev/bench/data/swe-live/items --lang go --since 2026-01-01 --limit 5 --seed 1
   ```

3. **Gate items** before any Pivot run: the oracle must pass, `nop` must fail, and a B item's oracle must fail. Only gated items go into a run.

   ```sh
   python3 bench/gate/gate.py gate <name> <kind> <src> <workdir>
   python3 bench/adapters/spreadsheetbench2.py gate --ids 01_01,06_01 && python3 bench/adapters/spreadsheetbench2.py passed
   ```

4. **Run a batch.** One item per bundle measures items alone. Several items per bundle, with talk, measures routing under concurrency; `burst` sends every job at once, before Main handled the first:

   ```sh
   python3 bench/run_batch.py --items bench/gate/passed.json --count 30 --seed 1 --name <batch> --per-bundle 1 --concurrency 2
   python3 bench/run_batch.py --items bench/adapters/own-passed.json --count 6 --seed 0 --name <batch> \
     --per-bundle 3 --talk followups,status,unrelated
   python3 bench/run_batch.py --items bench/adapters/own-passed.json --items bench/adapters/spreadsheetbench2-passed.json \
     --count 5 --seed 0 --name <batch> --per-bundle 5 --talk burst,status,unrelated
   ```

   `--items` can be given more than once; the sample is drawn from all lists together. `--dry` builds the bundles and prints the record without running. A new `--name` is required for every batch.

   `--heavy-concurrency N` caps heavy bundles (any SWE item) at N under the total `--concurrency`: the runner then starts each bundle as its own `harbor trial start` in one job directory, and a free slot goes to the first waiting bundle the caps allow, so light items keep running while a SWE item waits. `--holdable` starts trials the same way with no heavy cap, and `--host-cap N` (which implies it) starts a trial only while the host runs fewer than N trial `main` containers in all, this batch's and other jobs'. In this mode a guard pauses new starts by creating `<batch>/HOLD` (deleting it resumes); running trials go on. Without any of the three the batch is one `harbor run -n <concurrency>`, as before.

   `--shard K/N` runs share K of N of the seeded sample on this host (heavy and light bundles dealt round-robin apart), for a batch split across machines. Run the same command with `--shard 0/2` on one host and `--shard 1/2` on the other, copy the second job back, and join both with `python3 bench/merge_jobs.py <jobs>/<date>__<batch> mini=<job> macbook=<job>`; the merged job reads like one for `report.py` and `check_outcomes.py`. The setup of the second host is in `~/.pivot-dev/bench/results/two-host-setup.md`.

5. **Report:**

   ```sh
   python3 bench/report.py ~/.pivot-dev/bench/jobs/<date>__<batch> [more jobs…] [--json out.json]
   ```

6. **Explore trials** in a static site: one page per trial (outcome, reward, every conversation), per item across arms, and the method and reviewer pages. It only reads the bench directory and this checkout (`git show`), and writes only to `--out`:

   ```sh
   python3 bench/explorer/build.py ~/.pivot-dev/bench [--out <dir>] [--defects-url <url>]
   python3 -m http.server 8768 --directory ~/.pivot-dev/bench/results/explorer
   ```

   Which jobs make up each arm is the `ARMS` table at the top of `build.py`; a job in a second host's folder under `jobs/` is found by its name. The audits and tables the reports cite are in `bench/tools/`; each prints its arguments in its first lines.

**A change mid-work (InterventionBench).** The person changes an AppWorld task in its Ticket's thread once the item's Executor made half the requests the same task took alone. Build the AppWorld image, the sample and the gated lists; run A and B; let `set-k` read the A runs; then run A->B. The recipe and what each number means are in `.agents/skills/verify-bench/features/intervention.md`.

```sh
T=$(bash bench/appworld/build-image.sh)
python3 bench/adapters/interventionbench.py build --data <repo>/data/appworld_interventions.jsonl --limitations <repo>/data/known_limitations.json --image $T
python3 bench/adapters/interventionbench.py gate --workers 3 && python3 bench/adapters/interventionbench.py passed
python3 bench/run_batch.py --items bench/adapters/interventionbench-passed-a.json --items bench/adapters/interventionbench-passed-b.json --count 99 --seed 0 --name <batch>
python3 bench/adapters/interventionbench.py set-k ~/.pivot-dev/bench/jobs/<date>__<batch>
python3 bench/run_batch.py --items bench/adapters/interventionbench-passed-ab.json --count 99 --seed 0 --name <batch2>
python3 bench/report.py <both jobs>
```

Offline checks of the runner, the explorer and the replay tools, with no model and no Docker:

```sh
node --test bench/runner/*.test.ts
npx tsc -p bench/tsconfig.json
python3 -m unittest discover -s bench -p 'test_*.py'
```

In the explorer, every count and every cell come from one classification (`trial_class` in `explorer/build.py`): a trial with no reward is `unscored`, and one whose item the verifier listed in `verifier-errors.txt` is `verifier_error` even though the bundle's `test.sh` wrote 0 for it. Neither is a wrong ready; both stay out of the pass-rate denominator, which is the scored trials, and the summary shows them apart.

## Arms

An arm is a configuration, not a branch: every arm runs from `experiment/bench`, picked per batch with `--config <file>` or mixed in one pool with `--arm NAME=<file>` (repeatable). The files are in `harbor/`; the image links every extension an arm may load, so switching arms needs no rebuild.

| Arm | Config | What it adds to plain Pivot |
|---|---|---|
| B0s | `pivot-config.b0s.json` | nothing: the bench's `bash` entry only |
| production | `pivot-config.production.json` | production's models and thinking level |
| P | `pivot-config.p.json` | sets the bench bash entry's 600 s command limit explicitly (also its default); `mainAccess` is gone from this branch, since dev runs Main and Executors through one shell runner, so with B0s's models P and B0s load the same settings here |
| T | `pivot-config.t.json` | the `skills` entry (`harbor/skills-t`, `pstack-tdd` read first) and the `agent-checks` check gate; no reviewer |
| R | `pivot-config.r.json` | the `agent-subagent` reviewer |
| R-terra | `pivot-config.r-terra.json` | R with the reviewer on a different model |
| R-b1 | `pivot-config.r-b1.json` | R with `reviewBundle1` on: no pass while a criterion is missed or unproven, a note never blocks, at most `rounds` failing reviews per request (a non-verdict is not one), a re-review gets commands and outputs but not the earlier reviewer's or the worker's sentences, the person's own words reach the criteria writer and every reviewer |
| D | `pivot-config.d.json` | `agent-subagent` with the builder role (`harbor/agents`) and `agent-dag` |
| D-forced | `pivot-config.dforced.json` | D, plus `dag-required` (`dag-required/`): a ready Report is refused until the work went through the graph and a builder |
| U | `--agent ultimate` or `--arm u=ultimate` | Ultimate instead of Pivot (`ultimate/`) |

R-b1 differs from R only by that setting, so the two compare on the same items in one pool (`--arm R=bench/harbor/pivot-config.r.json --arm R-b1=bench/harbor/pivot-config.r-b1.json`). With it off nothing a model reads changes, pinned by `extensions/agent-subagent/test/bundle1-off.test.ts`. A run of R-b1 feeds the existing review analyses unchanged: `replay/review_rounds.py` (a no-verdict review is an infrastructure attempt, a review past the limit a refusal, and it counts false blocks, where the review failed work the grader passes, and harms, where a repair lost a pass, from the bench-owned items' `--review-round-snapshots`) and `replay/review_evidence.py` (a finding marked a note is never a blocker; a `NOTE (` or `NOTE:` claim is one only for a variant with `"bundle1": true` in the dataset, as at run time, and the explorer reads the trial's bundle config for the same). `replay/bundle1_replay.py` replays stored trials offline and lists which would change under the bundle (`test_bundle1_replay.py`), counting failing reviews and no-verdict reviews per request from the person, as bundle 1 does; nothing replays a model's answer to a changed gate, so the effect of bundle 1 on outcomes is only measured by running R-b1.

Runs before the arms were joined here ran from one branch per experiment. Their exact code is kept by the tags `bench-run/t`, `bench-run/dag-forced`, `bench-run/two-host`, `bench-run/ultimate`, `bench-run/env-fix`, `bench-run/improve-125` and `bench-run/rerun-nobudget` (each the tip of `experiment/bench-<name>`), and every batch's commit is in its `runs.jsonl` line. `experiment/bench` also carries `main`'s Pivot from the merge on (see `MERGE-NOTES.md`), so a number from before the merge is not comparable with one after it without a rerun of the same arm.

## Rules

- Never remove, stop or prune containers, images or volumes that another run created; a cleanup once killed five live sessions. Filter by your own project names.
- An item counts only when its outcome came from Pivot. `none` means the harness lost the run, and such items are left out of the rates. An item whose verifier wrote no reward is listed apart.
- An item has a time budget only when its dataset sets one (SkillsBench `task.md`, a Harbor task's `task.toml`); the bench never invents one, so SpreadsheetBench 2, SWE-bench-Live and our own items run without. The budget runs from the moment the item's Ticket opens, minus the time its Tickets spend inside `review` calls (an unfinished one included): review is a cost the bench pays, not part of the item's work. Each result reports it as `reviewMs` (part of `workMs`), and an item whose reviews together pass `reviewBudgetMs` (spec item `review_budget_sec`, default 1800 s) is stopped like a budget stop, with a `reviewBudgetStop` note in the journal. When the budget runs out the runner stops the Ticket and the item ends `deadline` with cause `budget`. The session's wall clock and turn count (written into `session.json` by the bundle generator, overridable with `PIVOT_WALL_MS` and `PIVOT_TURN_LIMIT`) are backstops against a session that never ends (12 hours when an item has no budget), not measurement conditions, and an item they end has cause `session`. An item Main never opened a Ticket for ends `deadline` with cause `no-ticket`.
- Rates are compared only within one dataset and one group, and the pass rate is shown next to each rate.

## Known limits

- When Main does a job itself, its commands run in `main`, which has no item files, so that job fails.
- The agent still runs as root, and its network is not yet limited to the model proxy.
- Follow-ups today ask for something no verifier checks. A follow-up that carries information the item cannot pass without is not built yet.
- Terminal-Bench images that run as a non-root user fail the bundle's oracle copy.
- Terminal-Bench 4.1 items carry an 8-hour budget each, which makes a batch take days on the development machine; they wait until the other datasets have run. `bench/gate/passed.json` still lists them; draw from `bench/gate/passed-skillsbench.json` (the same SkillsBench items alone) and the adapter lists until then.
