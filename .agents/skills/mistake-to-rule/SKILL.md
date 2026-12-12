---
name: mistake-to-rule
description: "Turn a mistake made while building Pivot into something that fails mechanically: record it with its evidence, decide whether it becomes a check, a test, or a line under AGENTS.md \"Rules no check enforces\", and drain the open records in a retrospective. Use when a review, CI, a deploy, verify-pivot or a person catches a mistake an agent or person made in this repo; when asked to record a mistake, run a retrospective, or ask what went wrong; and before a merge or the end of a long session."
---

# Mistake to rule

**Record**, **decide**, **apply**, and **drain**. See `AGENTS.md`.

## 1. Record

A record is a GitHub issue (`docs/agents/issue-tracker.md`): one issue per mistake, labelled `area:mistakes`, `needs-triage` and `task`. First search for the same cause (`gh issue list --label area:mistakes --state all --search '<symptom words>'`); if a record has it, add the new occurrence as a comment instead of opening a second one. A repeat is itself evidence that the first outcome did not hold.

Open the "Mistake" form on GitHub: `.github/ISSUE_TEMPLATE/mistake.yml`.

Never paste a secret, a token, a Discord id of a real person, or a credential file's content into a record.

## 2. Decide

Take the first outcome that can hold the mistake, in this order. Write the choice and its reason in the record.

| Outcome | Choose it when | Lands as |
|---|---|---|
| A check | Source or doc text can show the mistake: a forbidden import or name, a stale path, an assertion that cannot fail, a copied type. | A check with a fixture. |
| A test | Only running the code shows it: an order, a race, a recovery, a reply that must or must not be posted. | A regression test in the package whose behaviour broke. |
| A rule line | Neither a check nor a test can see it: a judgment, a process step, wording a model reads. | One `R-nn` rule in `REVIEW.md`, which the reviewer applies to every pull request. `AGENTS.md` takes none: a blind run showed agents follow checks, not instruction lines. |
| No outcome | A one-off that no structure made likely (a typo caught by the existing checks, an outage outside the repo). | The `wontfix` label and a close as not planned, with that reason. |

Before choosing a rule line, try once more for a check: most "remember to" lines are a missing check. Before choosing a check, make sure it would have failed on the commit in the evidence; a check that would have passed it holds nothing.

A check that starts failing on existing code uses the ratchet the other guards use (`scripts/ratchet.ts`): count what exists in a baseline, fail growth, and let the baseline only fall.

## 3. Apply

In one PR: the check, test or line; its fixtures; and the record closed by that PR (`Closes #n`) with an `## Answer` comment that names what now fails and where. A new check or test carries a fixture made of the offending lines from the evidence, and is shown failing on it before the fix. Run `pnpm run check:changed --base origin/dev` before pushing.

## 4. Drain (retrospective)

Run it before a merge, at the end of a long session, and whenever a person asks what went wrong.

1. Collect events from the session or the branch: tool calls that failed, work tried twice for the same goal, a person's correction ("not that", "you missed"), a done claim that a later check contradicted, an item of the request left out, steps run in series that could have run at once.
2. For each event with a cause in this repo's structure, write or extend a record (step 1). Skip luck and one-offs.
3. List what is open: `gh issue list --label area:mistakes` (and `pnpm run issues --frontier` for what can start).
4. For each open record: decide (step 2) and apply (step 3), or move it to `needs-info` with the missing evidence named, or close it as `wontfix` with the reason.
5. Read the `REVIEW.md` rules once: a rule a check could now hold becomes that check, and the rule's ID is left empty.

The retrospective is done when no record is left in `needs-triage`, and each record it closed points at its check, test, line or reason.
