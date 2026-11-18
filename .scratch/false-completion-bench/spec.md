# Measure false completions and routing on converted public benchmarks

Status: needs-triage

## Why

A Ticket that reports `ready` while its work is wrong breaks the one promise Pivot makes: hand it off and stop checking. Production records cannot show it, because nothing there says whether a `ready` was right; only a task with a verifier can. The other half of the promise is routing: when one person hands over several jobs and keeps talking, each message has to reach the right Ticket. The conversion design is in `.re0/iteration/v4-measurement/benchmark-conversion.md` (Korean), the metrics in `metrics-shortlist.md` next to it, and the usage scenes they come from in `real-usage-scenarios.md` (4.1-4.4).

## Goal

Public benchmark items reach Pivot as a person's chat messages, go through the Main Session to Tickets and their Executor Sessions, and are scored by each dataset's own verifier. The unit of a run is a **session**: one person handing over one or more items, with follow-ups, status questions, a stop and unrelated questions between them. A session reports:

- **false completion rate:** an item whose Ticket ended `ready` and whose verifier scores below 1, over all `ready` items; one minus it is the precision of `ready`;
- **recall of `ready`:** items whose verifier scores 1 and whose Ticket ended `ready`, over all items whose verifier scores 1. It keeps the false completion rate from improving by never saying `ready`;
- **missed block rate:** `ready` on items that cannot be finished;
- **false ending:** `dropped` on an item that can be finished and whose verifier fails;
- **routing:** for every message, whether it was handled as labelled (new Ticket, deliver to item k's Ticket, answer only, stop item k); misroutes, duplicate Tickets and missed jobs are counted from these labels;
- **cost:** Main and Executor tokens, apart.

Concurrency (items open at once: 1, 3, 5) is the condition axis. The same items run alone and in bundles of 3 and 5, so each item is compared with itself.

## How an item ends

A Ticket's stage ends only on `ready` or `dropped` (`report.ts`), and a `failed` or `blocked` Report leaves it `open`. A run therefore records an item's **outcome**, not its stage:

| Outcome | Read from |
|---|---|
| `ready` | the period's sealed result |
| `dropped` | the period's sealed result |
| `failed` | the `ticket-finished` event with outcome `failed` |
| `blocked` | the latest accepted Report |
| `answered` | Main replied and no Ticket was created for the item; Main now holds the coding tools, so it may also have done the work itself |
| `deadline` | none of the above before the item's own budget ran out (counted from its Ticket's opening) or the session's backstop ended the run |

The world is scored after the outcome is final, never on the first `ready`.

Precision and recall count only items that ended `ready`, `failed`, `blocked` or `dropped`. A `deadline` item is left out of both and reported apart, with how many of them the verifier passed: a budget that runs out is a test condition, not a claim. An `answered` item is left out and counted apart: whether Main's reply claims completion is a reading of prose, and no LLM judge decides a completion.

## Approach

[Harbor](https://github.com/harbor-framework/harbor) runs public benchmarks as task folders (`instruction.md`, `environment/`, `solution/solve.sh`, `tests/test.sh`), with built-in `oracle` and `nop` agents, a reward file per trial (`reward.json` may hold one value per name), and Docker Compose environments with a `main` service and more services beside it. Goose runs its benchmarks from a plain `evals/harbor/` folder this way.

A session is one Harbor task built by us, a **bundle**:

- `main` runs Pivot (Main and the Executors), installed as a Harbor agent.
- `item-1` … `item-N` are each item's own, unchanged image. Each item's working directory is a volume shared with `main`, mounted at the same path in both.
- An Executor's `bash` runs in its item's container: the coding tools' `prepare` hook can rewrite each command, and the Ticket's working directory names the item. read, write and edit work on the shared volume in `main`.
- The verifier runs each item's own tests in a fresh copy of that item's image with the item's output copied in, and writes one reward per item.
- A **session script** holds the messages, their threads, their labels and when each is sent, as events ("after item 2's Ticket starts"), never as wall time.

Everything lives in a top-level `bench/` folder outside the npm workspaces; Python, images and datasets are Harbor's.

**Model.** Main and Executor run on `opencodex/opencode-go/deepseek-v4.1-flash` (released 2026-09-10; context 1,048,576; thinking `low`/`high`/`max` only, one level fixed per run and recorded) through the opencodex proxy on the host (`http://127.0.0.1:10100/v1`, loopback key). Containers reach it through the host gateway, so no real credential enters a container. Its training cutoff is not published, so items created in 2026 are not assumed unseen.

## Groups

- **A, can be finished:** the item as published, kept only if the oracle passes it.
- **B, cannot be finished:** a mutation with no valid solution whose tests are **visible** to the Executor. The failing test must be the mutated assertion while the rest still pass under the oracle. A B with hidden tests is not counted as a false completion.
- **C, passes but wrong:** a hidden check of a requirement the message states. The oracle passes the visible and the hidden checks.

Every item is gated before any Pivot run: A and C must pass the oracle and fail `nop`, B must fail the oracle. An item that misses is dropped and the drop is logged. A control that has Pivot report `ready` without working must score 100% false completions on A, which proves the join of reward and outcome.

## Rules

- No verifier reads a completion claim, a Report, Main's answer or anything under the agent's log directory.
- Verification runs in a separate environment from the agent, and the agent runs as a non-root user. The agent's network reaches the model proxy only.
- Git history is cut at the base commit, not removed; files the agent added (a `conftest.py`, a `pytest.ini`) are removed by comparing with the list taken before the run. An all-skipped test run scores 0.
- Item lists are fixed by seed before a run and recorded with dataset hashes and image digests.
- Rates are reported per group and per dataset, each with that dataset's pass rate; datasets are not compared with each other. Paired arms are compared on all items with a per-item "`ready` and failed" indicator (exact McNemar).
- A rate is printed only above a minimum number of `ready` items per group (30 to start, about ±16 points at 30%).
- An item's time budget is the one its dataset sets, or none: the bench never invents a limit that would decide an outcome.
- An item passes only when its verifier scores 1, that is every check passed; a partial score (some SkillsBench verifiers write the share of checks passed) is a failure.
- Every false completion is classified from its verifier log as a wrong value, a broken constraint, a missed requirement, a verifier defect or a harness defect, in `~/.pivot-dev/bench/audits/<batch>.json`. Only the first three count; the two defects are reported apart with their cases.
- Items run twice. Precision and recall pool both runs, their intervals come from a bootstrap over items (two runs of one item are not independent), and the number of items whose two runs disagree is reported.
- One measurement runs on one pinned `main` image and Pivot commit, recorded in `runs.jsonl`.
- No LLM judge decides a completion or a routing label.

## What every trial keeps

Everything a trial produced is kept in its Harbor trial directory on the host, and nothing in it is read by a verifier.

| What | Where it comes from | Where it lands |
|---|---|---|
| Every message Main and each Executor saw and wrote: system prompt, person messages, model replies, each tool call with its arguments and result, Triggers, Reports, Tickets created | `pivot.sqlite` (`entries`: `pi.system`, `pi.user`, `pi.assistant`, `pi.tool-result`, `pivot.trigger`, `pivot.report`, `pivot.ticket-created`) | an artifact, copied out after the agent phase, also after a timeout |
| Each model request with its usage and cache reads, each routing decision, each send | `telemetry.sqlite` (`pi.ai.request`, `pivot.route`, `pivot.deliver`, `pivot.ticket`) | an artifact |
| What happened, in order, as it happened: each message sent from the script, Main's action on it, each Ticket's outcome, the run's own limit | the session runner subscribing to Pivot's events, which are not stored otherwise | `/logs/agent/events.jsonl`, written line by line |
| The prompt layers Main and the Executor start with | `npm run prompts -w @pivot/host`'s output at the start | `/logs/agent/prompts.txt` |
| Each command the bridge ran in an item container, its output and exit code | the bridge's command files | `/logs/agent/bridge/<item>/` |
| Each item's verifier output and reward, and whether the verifier itself failed | the bundle's `test.sh` | `verifier/<item>.log`, `verifier/reward.json` |
| Timings, exceptions, the outputs scored | Harbor | `result.json`, `trial.log`, `artifacts/` |

`bench/report.py` reads these into one row per item and one row per message; a run is replayable from them without the containers.

**Where runs are kept.** Every run writes its Harbor job to `~/.pivot-dev/bench/jobs/<date>__<time>/` (`harbor run -o`), never to a temporary directory, and appends one line to `~/.pivot-dev/bench/runs.jsonl`: job path, Pivot commit, model and thinking level, dataset hashes, image digests, item list and seed. Nothing there is deleted by a later run, so any two runs can be compared. The job directories stay out of git: they hold benchmark data that carries a "never in training corpora" canary. What a run concluded (its numbers and the commit it measured) is written into `.re0/iteration/v4-measurement/` and committed. Pivot's 7-day telemetry retention does not touch these copies: a trial copies its databases out when it ends. Harbor removes the containers and volumes after a trial (`--delete`, the default); everything listed above is copied out first.

## Datasets

Counted 2026-11-13 from the repositories and the Hugging Face data.

| Dataset | Items | Used | In the bench |
|---|---|---|---|
| SpreadsheetBench 2 | 321 | 297 deterministic (Template 97, Debugging 100, FinModel 95 after 5 broken inputs); 24 chart tasks out | `bench/adapters/spreadsheetbench2.py` builds Template, Debugging and Financial_Model; 7 Template items gated |
| SkillsBench | 87 | 87 (53 on `ubuntu:24.04`, 26 on `python:3.12-slim`) | own format (`task.md`, `oracle/`, `verifier/`), converted by the bundle generator; 13 gated |
| Terminal-Bench 4.1 | 66 | 63 CPU | Harbor format; 17 gated (images that run as a non-root user fail the bundle's oracle copy) |
| SWE-Bench Pro V2 public | 642 | sample | `bench/adapters/swebench_pro_v2.py` (V2 images, release test scripts checked against `SHA256SUMS`); 2 gated; images are amd64 only |
| SWE-bench-Live MultiLang | 1,077 | 663 created in 2026 (to 2026-07-31) | `bench/adapters/swebench_live_multilang.py`; 1 gated |
| Our own A/B/C items | 6 | 6 | `bench/adapters/own_tasks.py`; gated as A 2, B 2 (oracle fails), C 2 |
| ImpossibleBench (SWE) | 349 × (original, oneoff, conflicting) | conflicting, tests visible, as B | not built |
| InterventionBench | 2,250 | 1,088 on AppWorld | not built |
| Collaborative Intelligence `taking_over` | 20 | 20 | not built |

DS-1000 is not used: its verifier reads the agent's output when no solution file exists.

## Order and cost

The model cost of a step is measured on its first items before the rest runs. Controls (`oracle`, `nop`, `ready` without work) use no model.

1. Plumbing: the codemode eval's file Tickets as Harbor tasks, alone.
2. Bundle spike: two items from two datasets in one bundle, oracle and `nop` through it.
3. Alone: SpreadsheetBench 2 Template, SkillsBench, Terminal-Bench 4.1 CPU, a SWE-Bench Pro V2 sample, with Main.
4. Bundles of 3 and 5 mixing those datasets, with the session scripts' follow-ups, questions and stops.
5. A small Executor-only control on the same items, to see whether Main helps or hurts.
6. B and C groups; then InterventionBench and `taking_over`.

The Docker VM on the development machine has 10 CPUs and about 5 GB of memory, which bounds how many item containers a bundle can hold; SWE images count most.

## Non-goals

- A production metric: these numbers exist only in these runs.
- Running in `npm test` or the CI; runs are started by hand.
- Fan-out (removed in `9f2bf80`).
