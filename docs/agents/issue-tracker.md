# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`. This repo does not use GitHub Issues or any remote tracker, so no `gh` command is part of the workflow. Planning and slices before the 1st milestone are still in [`docs/roadmap.md`](../roadmap.md); a `.scratch/` file records one piece of work that the roadmap does not already describe.

**The tracker is local for now.** No remote tracker exists and none is created until the 1st milestone starts; moving to GitHub Issues after that is a decision of its own, noted in the roadmap. Until then `.scratch/` in this repository is the only place work is tracked: an issue is written, claimed, answered and closed in the same commits as the code, and there is nothing to mirror to `gh`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a `## Comments` heading
- Use the terms of `GLOSSARY.md` in titles and bodies (Ticket, Assignment, Executor Session). A `.scratch/` issue is not a Pivot Ticket; call it an issue.
- `.scratch/` is tracked by git, so issues travel with the code and are reviewed like it.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a file with one **child** file per ticket.

- **Map**: `.scratch/<effort>/map.md` (the Notes / Decisions-so-far / Fog body).
- **Child ticket**: `.scratch/<effort>/issues/NN-<slug>.md`, numbered from `01`, with the question in the body. A `Type:` line records the ticket type (`research`/`prototype`/`grilling`/`task`); a `Status:` line records `claimed`/`resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top. A ticket is unblocked when every file it lists is `resolved`.
- **Frontier**: `npm run issues:frontier` lists the issues that are open, unblocked and not deferred, first by number.
- **Claim**: set `Status: claimed` and save before any work.
- **Resolve**: append the answer under an `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.

## The commands

`npm run issues` (one line per issue, with its blockers), `npm run issues:blockers`, and `npm run issues:frontier`. A flag after `npm run issues` needs `--` (`npm run issues -- --frontier`): npm eats an unrecognised flag, and the command then quietly prints the full list. They parse the conventions above rather than keeping a second list, and they exit 1 when an open issue names a blocker that can never clear (missing, or closed `wontfix`). The parser is line-based, so one writing rule follows:

- Every `feature/NN` on the `Blocked by:` line is a blocker, and a bare number means the same feature. Prose on that line is ignored (`(paths)`, `unless done together`). To name another issue without blocking on it, write it in the body, not on that line.
- A dependency that is not an issue (a decision, an ADR to write) cannot be seen by the command; put it in the body and keep `Blocked by:` for issue references.
- `Deferred: <reason>` marks an issue that is open but must not start; the frontier leaves it out.
