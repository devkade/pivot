---
name: mistake-to-rule
description: "Turn a mistake made while building Pivot into something that fails mechanically: record it with its evidence, decide whether it becomes a check, a test, or a line under AGENTS.md \"Rules no check enforces\", and drain the open records in a retrospective. Use when a review, CI, a deploy, verify-pivot or a person catches a mistake an agent or person made in this repo; when asked to record a mistake, run a retrospective, or ask what went wrong; and before a merge or the end of a long session."
---

# Mistake to rule

A mistake fixed once comes back unless something fails the next time. This repo's answer is already written in AGENTS.md: a decision that must keep holding becomes a check or a test, and only what no check can hold becomes a line under "Rules no check enforces". This skill is the loop that gets a mistake there: **record** it while the evidence is fresh, **decide** what holds it, **apply** that in the same commit that closes the record, and **drain** the open records in a retrospective so none waits forever.

Fix the structure that let the mistake happen, not the instance. "Be careful next time" is not an outcome.

## 1. Record

A record is a GitHub issue (`docs/agents/issue-tracker.md`): one issue per mistake, labelled `area:mistakes`, `needs-triage` and `task`. First search for the same cause (`gh issue list --label area:mistakes --state all --search '<symptom words>'`); if a record has it, add the new occurrence as a comment instead of opening a second one. A repeat is itself evidence that the first outcome did not hold.

Open it with `gh issue create --title "<What went wrong, in one line>" --label area:mistakes --label needs-triage --label task --body-file <file>`, the body being:

```markdown
## Symptom
What failed or was wrong, as observed.

## Behaviour
The scenario once, as Given / When / Then: what should have happened, then `But` what happened instead.

## Cause
The assumption, missing step or missing check that let it happen. Name the structure, not the person.

## Design sketch
A Mermaid diagram of the modules involved and how they relate (dependency, call or data flow), marking where it goes wrong, and a line on the coupling that let it happen. One line saying so when a single module is involved.

## Impact
What it cost: a broken main, a revert, a wrong reply posted, a review round, hours.

## Evidence
At least one pointer someone else can open: a commit SHA, a PR or review link, a CI run, a test name with its
failing output, a log path, a verify-pivot journey. A record without evidence stays `needs-info`.

## Candidates
The check, test or rule line that would have caught it, if one comes to mind.
```

Never paste a secret, a token, a Discord id of a real person, or a credential file's content into a record.

## 2. Decide

Take the first outcome that can hold the mistake, in this order. Write the choice and its reason in the record.

| Outcome | Choose it when | Lands as |
|---|---|---|
| A check | Source or doc text can show the mistake: a forbidden import or name, a stale path, an assertion that cannot fail, a copied type. | A new rule in `scripts/check-deps.ts` (B-rules), `scripts/check-stale-paths.ts` (S-rules), `scripts/check-tests.ts`, a Biome rule in `biome.jsonc`, or a pinned hash. Each has fixtures in its `*.test.ts`. |
| A test | Only running the code shows it: an order, a race, a recovery, a reply that must or must not be posted. | A regression test named and commented with the record's id (`CODING_STANDARD.md`, Tests), in the package whose behaviour broke; a contract suite under `packages/extension-api/src/testing/` when every adapter must hold it. |
| A rule line | Neither a check nor a test can see it: a judgment, a process step, wording a model reads. | One line under "Rules no check enforces" in `AGENTS.md`. Keep that list short: a new line needs a reason no check can hold it. |
| No outcome | A one-off that no structure made likely (a typo caught by the existing checks, an outage outside the repo). | The `wontfix` label and a close as not planned, with that reason. |

Before choosing a rule line, try once more for a check: most "remember to" lines are a missing check. Before choosing a check, make sure it would have failed on the commit in the evidence; a check that would have passed it holds nothing.

A check that starts failing on existing code uses the ratchet the other guards use (`scripts/ratchet.ts`): count what exists in a baseline, fail growth, and let the baseline only fall.

## 3. Apply

In one PR: the check, test or line; its fixtures; and the record closed by that PR (`Closes #n`) with an `## Answer` comment that names what now fails and where. The commit message carries the reason, as AGENTS.md asks. A new check or test carries a fixture made of the offending lines from the evidence, and is shown failing on it before the fix. Run `npm run check:changed -- --base origin/dev` before pushing.

## 4. Drain (retrospective)

Run it before a merge, at the end of a long session, and whenever a person asks what went wrong.

1. Collect events from the session or the branch: tool calls that failed, work tried twice for the same goal, a person's correction ("not that", "you missed"), a done claim that a later check contradicted, an item of the request left out, steps run in series that could have run at once.
2. For each event with a cause in this repo's structure, write or extend a record (step 1). Skip luck and one-offs.
3. List what is open: `gh issue list --label area:mistakes` (and `pnpm run issues --frontier` for what can start).
4. For each open record: decide (step 2) and apply (step 3), or move it to `needs-info` with the missing evidence named, or close it as `wontfix` with the reason.
5. Read "Rules no check enforces" in `AGENTS.md` once: a line a check could now hold becomes that check, and the line goes.

The retrospective is done when no record is left in `needs-triage`, and each record it closed points at its check, test, line or reason.
