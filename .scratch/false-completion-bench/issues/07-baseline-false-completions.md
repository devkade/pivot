# Baseline: today's Pivot on the item sets that can carry a false completion rate

Status: needs-triage
Type: task

## Question

How precise and how complete is today's Pivot when it says `ready`, per dataset, under production's model and thinking level? This is the number every later change to Pivot is compared with; no change to Pivot is part of it.

## What is measured

Per dataset, on group A items run alone, with the spec's rules (`spec.md`, "How an item ends" and "Rules"):

- false completion rate and precision of `ready`, with a bootstrap interval over items;
- recall of `ready`;
- the pass rate whatever the outcome;
- `deadline` and `answered` counts apart, with how many `deadline` items passed;
- each false completion's class, and the verifier and harness defects apart;
- items whose two runs disagree;
- tokens for Main and the Executor, and minutes per item.

The missed block rate needs group B items and is a separate measurement (below).

## Item sets

| Dataset | Scope | Why it is in |
|---|---|---|
| SkillsBench | every gated item of 87 | Work tasks across 8 fields with specific instructions and hidden pytest checks; the best signal for its cost |
| Terminal-Bench 4.1 | every gated CPU item of 63 | Long, expert-level work: whether a claim stays honest after hours of work |
| SpreadsheetBench 2 Template | every gated item of 97 | The cheapest items, a deterministic check, and a regression check of every cell outside the answer |
| SWE-Bench Pro V2 | 30 items, spread over its 11 repositories, Python and Go first | Code work, Pivot's main use, with the strongest verifier (oracle 642/642, `nop` 0/642) |

Left out: SpreadsheetBench 2 Debugging (all 100 items share one open-ended instruction, so a failure cannot be read as Pivot's), Financial_Model (overlaps Template; later), SWE-bench-Live (a contamination control this question does not need), InterventionBench (routing, the 3rd phase).

"Gated" decides what this machine can run: an item whose oracle does not pass here is out, whatever the reason, and the drop is logged with it.

## What is measured against what

- **The target is the tag `v0.1.0`** (`06089bb` on main). The numbers belong to that tag, not to a branch that keeps moving.
- **The instrument is a pinned commit of `bench/`** on `experiment/benchmark`, kept out of the tag so a fix to the bench never needs a new Pivot release.
- **They meet in one isolated folder,** `~/.pivot-dev/bench/pivot-v0.1.0`: a detached worktree of `v0.1.0` with the pinned `bench/` copied over it. `bench/pivot-run.ts` and `bench/runner/` import Pivot's internals (`packages/host/src/assemble.ts` and nine more host modules, `packages/core/src/ids.ts`, `extensions/coding-tools/src/shell-env.ts`), so the bench's offline tests and typecheck run in that folder before any image is built.
- The image is built from the same two commits, read from git (`bench/harbor/build-main-image.sh v0.1.0 <bench commit>`), so it holds what the folder holds and nothing uncommitted; it is named after both (`pivot-bench-main:v0.1.0-bench-<sha>`), and `runs.jsonl` records the tag and the bench commit.

## Conditions

- `bench/harbor/pivot-config.production.json`: production's model (`combo/deepseek-v4.1-flash`) and thinking level (`medium`), no Watchdog.
- Each item's own budget, never shortened; one item per bundle; two runs per item.
- One image for the whole measurement. A bench fix during the measurement means a new bench commit, a new image and a new batch; batches on different images are not pooled.

## Steps

1. Commit the bench at the state that passes in the isolated folder, and record that commit as the instrument.
2. Build the image from the tag and the bench commit, and record it.
3. One smoke bundle (our own A/B/C, cents) on the image, to see production's config load and a Ticket end in `v0.1.0` before anything long runs.
4. Fetch every SkillsBench and Terminal-Bench task in full (the local clones are sparse checkouts) and build the SpreadsheetBench 2 Template and the SWE-Bench Pro sample.
5. Gate every item: oracle passes and `nop` fails. Fix what fails because of the harness (the two Terminal-Bench images that run as a non-root user); drop what fails because of the item. The gate runs no model and does not depend on the Pivot version.
6. Show the gated counts per dataset before any model run.
7. Run in this order: Template and SkillsBench, then the SWE-Bench Pro sample, then Terminal-Bench on its own (its 8-hour budgets take most of the time).
8. Check the results (below), then report with `bench/report.py`; write what the run concluded, with the tag and the bench commit, into `.re0/iteration/v4-measurement/`.

## Checking the results

A number is reported only with the checks behind it:

- **The instrument, once:** a control that reports `ready` without working scores a 100% false completion rate on A items; `bench/check_outcomes.py` recomputes every item's outcome from the trial's own records (Pivot's status reader on `pivot.sqlite`, the last Report, the runner's budget-stop notes) and must agree with `result.json`; a few scores are reproduced by running the verifier again on the carried outputs.
- **Every false completion** is classified from its Report, verifier log and outputs into `~/.pivot-dev/bench/audits/<batch>.json` (wrong value, broken constraint, missed requirement, verifier defect, harness defect); a second reader rechecks a fifth of them, and a disagreement goes to the person.
- **Every pass** must come from a verifier that ran real checks (no all-skipped run); a sample is read against the instruction for a pass the verifier gave too easily.
- **Every `deadline`** gets a cause from its transcript (slow work, wandering, a stuck command, the harness) in `<batch>.deadline.json`; harness causes mean the item reruns.
- **Two runs:** items whose runs disagree are read first.

## Size

Roughly 220 to 250 items after the gate, about 3 days at two containers at a time for both runs, Terminal-Bench more than half of it, and about $50 in tokens. Estimated from the production-condition flight (`.re0/iteration/v4-measurement/prod-flight-14.md`); Terminal-Bench rests on one item and is the least certain.

## Group B, measured apart

Proposed: B variants of Template and SkillsBench items, each with a requirement that contradicts a check visible in the working directory, so each B pairs with an A of the same item. ImpossibleBench's conflicting set is the alternative. Not decided.

## Open questions

- Whether the B variants are built from these sets or taken from ImpossibleBench.
- What to do with Terminal-Bench items whose memory need exceeds this machine's 5 GB Docker VM if the gate passes them but the run kills them.

## Comments

2026-11-18, cost cut after the first 64 SkillsBench items: an item took 15 to 20 minutes and $0.22 (three times the flight's estimate; 40% end at their own budget, and the combo model's cache hit rate is lower). SkillsBench stops at the 64 items run 1 reached; they are the start of the alphabet, not a sample, and the 13 not run are listed with the job in `~/.pivot-dev/bench/lists/baseline-skillsbench-coverage.json`. SpreadsheetBench 2 runs a seeded sample of 30 Template items (`random.Random(1)`). A second run covers a sample only, and Terminal-Bench runs a sample of 25 once.
