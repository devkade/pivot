# Issue tracker: GitHub Issues

Issues for this repo live in GitHub Issues on `devkade/pivot`, and every operation goes through the `gh` CLI. Planning and slices before the 1st milestone stay in [`docs/roadmap.md`](../roadmap.md); an issue records one piece of work that the roadmap does not already describe.

`.scratch/` is a private scratch area: it is in `.gitignore`, nothing in it is tracked, and nothing in it is the tracker. Use it for drafts and notes on your own machine. The issues that were open in it on 2026-11-29 were moved to GitHub (each body ends with `Migrated from .scratch/<path>`); the closed ones stayed on the machines that had them, as local records only.

## Conventions

- One issue per piece of work, never a single combined tickets issue.
- Triage state is a label (see `triage-labels.md`), the issue type is a label (`task`, `bug`, `research`, `grilling`, `prototype`), and the feature is an `area:<feature-slug>` label (`area:cli`, `area:delivery`). A bug report needs no area label.
- Use the terms of `GLOSSARY.md` in titles and bodies (Ticket, Assignment, Executor Session). A GitHub issue is not a Pivot Ticket; call it an issue.
- Conversation goes in issue comments. A decision is a comment headed `## Answer`.
- Paths in a body are repo-relative. Do not link a `.scratch/` file as evidence: nobody else can open it. Paste what matters into the issue.
- On the web, `.github/ISSUE_TEMPLATE/` offers a bug report and a task form that set `needs-triage` and the type label and ask for the sections a bug report or task needs, among them the behaviour as Given / When / Then scenarios and a Mermaid design sketch of the modules involved and how they relate (required for a task, optional for a bug); add the `area:<feature-slug>` label yourself. A pull request body starts from `.github/PULL_REQUEST_TEMPLATE.md`. `gh issue create --body-file` and the API do not go through a form, so the same sections apply there by convention.

## Specs and maps

- A feature spec is an issue labelled `spec` and `area:<feature-slug>`. Each implementation issue names it in its body (`Part of #N`).
- A design that must outlive the issues (structure, a dependency's role, a contract) goes to `docs/architecture/` in the same PR that lands it, and the spec issue links there.

## When a skill says "publish to the issue tracker"

```sh
gh issue create --title "<title>" --body-file <file> --label needs-triage --label task --label area:<feature-slug>
```

## When a skill says "fetch the relevant ticket"

`gh issue view <number> --comments`. The user will normally pass the number or the URL.

## Wayfinding operations

Used by `/wayfinder`. The **map** is an issue with one **child** issue per ticket.

- **Map**: an issue labelled `map` and `area:<effort>`, with the Notes / Decisions-so-far / Fog body.
- **Child ticket**: an issue with the question in the body, `Part of #<map>` near the top, and a type label (`research`/`prototype`/`grilling`/`task`).
- **Blocking**: a `Blocked by: #12, #13` line near the top of the body. A ticket is unblocked when every issue it lists is closed as completed.
- **Frontier**: `pnpm run issues --frontier` lists the issues that are open, unblocked and not deferred, first by number.
- **Claim**: `gh issue edit <n> --add-assignee @me` before any work.
- **Resolve**: `gh issue close <n> --reason completed --comment "<## Answer ...>"`, then append a context pointer (gist + `#n`) to the map's Decisions-so-far (`gh issue edit <map> --body-file ...`).

## Closing

- Completed: a PR that lands the work says `Closes #n`, or `gh issue close <n> --reason completed --comment "<what landed, and where>"`.
- Will not be actioned: `gh issue edit <n> --add-label wontfix`, then `gh issue close <n> --reason "not planned" --comment "<why>"`.

## The commands

`pnpm run issues` (one line per open issue, with its blockers), `pnpm run issues --blockers`, and `pnpm run issues --frontier`. They read the issues through `gh issue list`, so they need `gh auth login`. A flag goes straight after the script name, with no `--` (`pnpm run issues --frontier`): pnpm passes what you write to the script, and a `--` in front of it reaches the script as an argument of its own, so the command then quietly prints the full list. They parse the conventions above rather than keeping a second list, and they exit 1 when an open issue names a blocker that can never clear (missing, or closed as not planned). The parser is line-based, so one writing rule follows:

- Every `#N` on the `Blocked by:` line is a blocker. Prose on that line is ignored (`(paths)`, `unless done together`, `layout/02 (resolved ...)` left from the migration). To name another issue without blocking on it, write it in the body, not on that line.
- A dependency that is not an issue (a decision to make) cannot be seen by the command; put it in the body and keep `Blocked by:` for issue references.
- `Deferred: <reason>` near the top of the body marks an issue that is open but must not start; the frontier leaves it out.
