---
name: report-templates
description: Before a final ready Report, read the template matching the main deliverable (code, research, prototype, plan or ops). Maps a short conclusion to existing Report fields without burying diagrams in documents.
---

# Final Report templates

Read only the matching file beside this SKILL.md: `code.md`, `research.md`, `prototype.md`, `plan.md` or `ops.md`. Resolve it from this skill's absolute directory in the skills list, not from the Ticket's working folder. For mixed work, choose the main deliverable's kind; do not stack templates.

Each template is a six-section content checklist: conclusion → request/scope → approach/design → changes/findings → verification → remaining. Map it to `text`, the sections of `body` and `evidence`, not literal headings. Omit items with nothing to say; do not leave empty placeholders. `text` is the standalone conclusion a messenger reader sees; `evidence` is the folded proof and stays top-level.

## Verification

Tests, lint, typecheck and CI are a precondition, not verification. They get one line in `text`: `checks:` with the result (pass, fail or not run) and the CI link when one exists. Keep the label and its result in English; the rest of the Report is in the person's language. A Report whose work has no tests, lint, typecheck or CI omits the line.

Verification is evidence from the real surface the change affects, not from fixtures. A `picture` of type `file` carries a screenshot or GIF; a video goes by path or link in `evidence`.

- UI: before/after screenshots at 1440 px and 390 px wide, and in both appearances when the colours changed and the UI has both, taken from the running product — Pivot's own console on a non-production Pivot instance, or the app's real stack. Interaction (click, drag, paste, keyboard, animation) also gets a short recording.
- Bug fix: the bug on the real surface before the fix, and its absence after.
- Prompt, tool or routing behaviour: a real end-to-end run, what was sent and what came back.
- Security: the actual attack input shown blocked.
- Performance: before/after numbers under the same conditions, with the method.
- CLI or ops: the command with its real output, or a terminal recording.
- Research or plan: sources and the facts checked.

Attach the pictures to the Report, and post them on the pull request when the work has one and the brief allows writing to it. When no real surface was used, `text` says so in the person's language, and `evidence` holds whatever detail the claim needs, rather than presenting a check as verification. Verify against a non-production environment unless the brief authorizes the target.

## Pull requests

A Report that lists pull requests says what each one contains before its numbers: number and title as a link, then one or two lines on the user-visible effect or the fix, with CI and merge state after. A list of numbers, SHAs and check counts tells a person nothing.

## Body sections

A new Report writes `body` as sections, read top to bottom: `{title, summary, visuals?, proof?}`. `title` is a short heading (at most 80 characters). `summary` is one to three lines saying what the reader should take from the visuals below it (at most 600 characters). `visuals` is one to four blocks: `markdown` prose or an ordinary table, `picture` for one structured picture, `changed` for the files a change touched, `commands` for what was run and printed, or `next` for display-only follow-up choices. `proof` is an optional folded raw-evidence block — commands with verbatim output, prose or a changed block. Put each claim and the picture that proves it in the same section, so a claim, the picture that proves it and the sentence that reads the picture sit together. A body may carry several pictures. Leave `parts` to Reports written before sections existed: it fixes the section order and allows a single picture.

The Report's first section holds its first visual: before/after screenshots at desktop and phone widths for UI, the before/after bug capture, a comparison chart for numbers, a Pele architecture or flow diagram, a `sequence` for message exchanges, a focused `diff`/`tree`/`code`, a `changed` block, a `commands` block with observed output, or a Markdown table for research. When no truthful visual exists (a failure before anything rendered, or a code-only/text-only change), make that first visual `{kind:"markdown", text:"why no visual is available", visualEvidence:"unavailable"}` instead of inventing a picture. Failed and dropped Reports use the same rule. Later sections may be summary alone: unverified scope and the next decision are ordinary sections too, with no reserved field and no emphasis Pivot adds itself. Raw command output, long changes and file lists fold by default while remaining reachable.

## Pictures: relationships or messages

Use `{type:"pele", source}` with Mermaid syntax rendered by Pele for relationships. Label arrows with what passes between parts; use subgraphs for containers. For example, `{type:"pele", source:"flowchart LR\nA -->|request| B"}`. Source is at most 20,000 characters; links and images are disabled. Use a `sequence` for compact message exchanges, or Pele's `sequenceDiagram` for richer sequence syntax. Charts compare numbers, tree/diff/code carry excerpts, and a `file` picture shows an artifact. A picture never replaces the sentence that draws its conclusion, and repeating a picture is better than one diagram stretched to carry two claims.

## Options without preview cards

Do not attach `preview` pictures to question/interview options or `next` options. Option content is just a label, a one-line predicted result and a recommendation when useful. Retain schema-required keys, but do not add visual preview cards. This applies to every Report, including questions sent before ready.

## Ordinary tables

Use Markdown in a `markdown` block, or in `text` only when it preserves a short standalone conclusion. Do not spend a picture on an ordinary table Markdown already renders.

Cells hold short values only: area, PR number, count or a one-line summary. Use at most about five columns and only the rows needed to support the conclusion. Put long explanations outside the table in nearby prose, and source/PR links outside cells in `text` or prose. Prefer a structured chart when the point is comparing numbers. Keep the conclusion and entry links visible first on a phone; do not turn the whole Report into a table.

## Structured pictures and separate documents

Reserve pictures for what Markdown cannot show well: graphs, sequence diagrams, charts, or tree/diff/code when useful; an image file can show an artifact. Diagrams use Pele source pictures, never Markdown fences; charts use structured objects. Do not use Markdown file pictures or embed whole documents inline. New Reports refuse `structure` and `mermaid` pictures; stored graphs and Mermaid pictures remain readable.

Keep long documents in a separate file. Give an available entry link in `text` or prose for opening separately; if no open URL exists, give the file path and say so rather than inventing a link. Short prose, ordinary Markdown tables and clickable links remain useful. The runtime schema lists the accepted picture kinds.
