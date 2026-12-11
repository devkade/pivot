---
name: report-templates
description: Before a final ready Report, read the template matching the main deliverable (code, research, prototype, plan or ops). Maps a short conclusion to existing Report fields without burying diagrams in documents.
---

# Final Report templates

Read only the matching file beside this SKILL.md: `code.md`, `research.md`, `prototype.md`, `plan.md` or `ops.md`. Resolve it from this skill's absolute directory in the skills list, not from the Ticket's working folder. For mixed work, choose the main deliverable's kind; do not stack templates.

Each template is a six-section content checklist: conclusion → request/scope → approach/design → changes/findings → verification → remaining. Map it to the named fields, not literal headings in `text`. The console still renders parts in its fixed order. Omit sections with nothing to say; do not leave empty placeholders. Include `changed` for code even when no files changed. `evidence` is top-level, not inside `parts`.

## Options without preview cards

Do not attach `preview` pictures to question/interview options or `next` options. Option content is just a label, a one-line predicted result and a recommendation when useful. Retain schema-required keys, but do not add visual preview cards. This applies to every Report, including questions sent before ready.

## Ordinary tables

Use Markdown in `how`, or in `text` only when it preserves a short standalone conclusion. Do not spend the single picture on an ordinary table Markdown already renders. This supersedes older general advice about table pictures for plans/check matrices.

Cells hold short values only: area, PR number, count or a one-line summary. Use at most about five columns and only the rows needed to support the conclusion. Put long explanations outside the table in `how`, and source/PR links outside cells in `text` or `how`. Prefer a structured chart when the point is comparing numbers. Keep the conclusion and entry links visible first on a phone; do not turn the whole Report into a table.

## Structured pictures and separate documents

Reserve the one optional picture for what Markdown cannot show well: sequence/structure diagrams, charts, or tree/diff/code when useful; an image file can show an artifact. Diagrams/charts must be structured objects, never Markdown/Mermaid blocks or mermaid pictures. Do not use Markdown file pictures or embed whole documents inline.

Keep long documents in a separate file. Give an available entry link in `text` or `how` for opening separately; if no open URL exists, give the file path and say so rather than inventing a link. Short prose, ordinary Markdown tables and clickable links remain useful. These are authoring rules, not changes to the runtime's accepted picture kinds.
