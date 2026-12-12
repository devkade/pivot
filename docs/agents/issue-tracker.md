# Issue tracker: GitHub Issues

Issues for this repo live in GitHub Issues on `devkade/pivot`, and every operation goes through the `gh` CLI.

## Conventions

- One issue per piece of work, never a single combined tickets issue.
- Triage state is a label (see `docs/agents/triage-labels.md`), the issue type is a label (`task`, `bug`, `research`, `grilling`, `prototype`), and the feature is an `area:<feature-slug>` label (`area:cli`, `area:delivery`). A bug report needs no area label.
- Use the terms of `GLOSSARY.md` in titles and bodies (Ticket, Assignment, Executor Session). A GitHub issue is not a Pivot Ticket; call it an issue.
- Conversation goes in issue comments. A decision is a comment headed `## Answer`.
- Paths in a body are repo-relative. Paste what matters into the issue.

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
- **Blocking / Frontier**: `scripts/issues.ts`, `scripts/issues.test.ts`.
- **Claim**: `gh issue edit <n> --add-assignee @me` before any work.
- **Resolve**: `gh issue close <n> --reason completed --comment "<## Answer ...>"`, then append a context pointer (gist + `#n`) to the map's Decisions-so-far (`gh issue edit <map> --body-file ...`).

## Closing

- Completed: a PR that lands the work says `Closes #n`, or `gh issue close <n> --reason completed --comment "<what landed, and where>"`.
- Will not be actioned: `gh issue edit <n> --add-label wontfix`, then `gh issue close <n> --reason "not planned" --comment "<why>"`.

## The commands

`scripts/issues.ts` reads the issues through `gh issue list`, so it needs `gh auth login`.
