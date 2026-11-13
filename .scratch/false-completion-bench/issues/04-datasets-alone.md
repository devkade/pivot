# Datasets alone: SpreadsheetBench 2, SkillsBench, Terminal-Bench 4.1, SWE-Bench Pro V2

Status: needs-triage
Type: task
Blocked by: 03

## Question

What are the false completion rate and the pair per dataset when each item runs alone through Main?

## What to build

- A SpreadsheetBench 2 adapter modelled on Harbor's `spreadsheetbench-verified`: the input file in `environment/`, the answer only in `tests/`, LibreOffice baked into the verifier image. Template first.
- Terminal-Bench 4.1 CPU tasks as published; SkillsBench converted from its `task.md` format (issue 01's generator), with pytest baked into its verifier image.
- The SWE-Bench Pro adapter moved to V2: the dataset's `docker_image`, `tests/test_patch.patch` written, `/tests` emptied before upload, git history cut at the base commit. Items with invalid gold patches out before the seed is drawn.
- Every item through the gate (oracle passes, `nop` fails) before any Pivot run; each item's message is its instruction rewritten once into a person's words, committed beside the original.

## Acceptance

1. Per dataset: gate drops listed, then outcomes, rewards and the spec's numbers, with the pass rate beside each rate.
2. The first 10 items of each dataset give a token cost per item, and the rest runs only after that cost is written down.

## Open design questions

- Thinking level for the run (`low` or `high`), fixed for all datasets.
- SWE-Bench Pro sample size under the cost measured in acceptance 2.

## Comments

2026-11-13, adapters and a first Pivot run on each (thinking `low`, fake channel on, one item per bundle):

- SpreadsheetBench 2: `bench/adapters/spreadsheetbench2.py` (Template, Debugging, Financial_Model; Visualization refused: VLM judge). Verifier: the dataset's `evaluation.py` pinned by SHA-256, with LibreOffice recalculation of input, golden and output (measured necessary: openpyxl output has no cached values). Gate: 7 Template items oracle 1 / nop 0; all 97 goldens pass and all 97 inputs fail the scorer. Pivot (`sb2-try1`): `template-06-01` ready and passed; `template-16-01` ready and failed (184/188 cells, `DirectCap!C42` 0.634 against 2.075).
- SWE-Bench Pro V2: `bench/adapters/swebench_pro_v2.py` (V2 images, release test scripts checked against `SHA256SUMS`, `safe.directory` baked in so the test-file restore is not a silent no-op). Gate: qutebrowser and navidrome oracle 1 / nop 0. Images are amd64 only and run emulated here. Pivot (`swe-try2`): navidrome `ready` and passed, 45 requests, about 10 minutes.
- SWE-bench-Live MultiLang: `bench/adapters/swebench_live_multilang.py`. Gate: `mage-544` (created 2026-03-15) oracle 1 / nop 0. Pivot (`swe-try1`): `ready` and failed (`TestParse` missing).

A runner fix came out of `swe-try1`: with a channel, Main's text next to its first tool call was read as an answer and the session settled after one request. With a channel, answers are now read only from sends to the message's thread.
