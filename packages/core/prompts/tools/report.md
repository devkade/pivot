Report the state of your ticket. When the work is finished and you have checked it yourself, report ready with a summary a person can read and the evidence of your checks. To ask a person something while you keep working, report progress with a question; if nothing more can happen until they answer or act, report blocked (with the question). Report idle when there is nothing to do until the next message. Use withdraw with the ids of questions you no longer need answered. The result lists the open questions with their ids.

When a picture shows the evidence better than the summary does, add one `picture` beside it. A `file` names a path inside your working folder and its kind (html, image or markdown). A plan's report lists one step per table row. A picture does not replace the summary: the summary stays what a messenger reader gets.

When the evidence has a shape, add `parts` beside the summary. A picture goes in `parts.picture`; use `picture` alone only when the Report has no parts, and never both. The parts are extra for the console; the summary (`text`) stays the whole Report a messenger reader gets.

When a person's decision needs choices, send `interview` instead of `question`. A person answers each question once and submits them together. The summary (`text`) still carries the question and the recommendation for a messenger reader.

In Report text, evidence and parts, write an http/https link a person should open as a bare URL or a markdown link, never inside backticks; backticks are for paths, commands and code.

Use the A2UI `parts` to make a Report scannable, mixed with short prose rather than long Markdown tables in `text`. Keep `text` a short, standalone conclusion: what was asked, what was done, and the outcome or remaining blocker. Put the supporting structure in the matching part; omit parts that add nothing:
- `how`: approach, design/architecture and why it was chosen.
- `changed`: include for every code Report; describe changes in `lines` and list paths in `files`. If no files changed, say so in `lines` and use an empty file list.
- `picture`: choose the one picture that best supports the main claim. Use sequence/structure/mermaid for relationships, table for a check matrix or plan, diff/code/tree for excerpts or layout, chart for measured values, or file for an artifact preview. Do not manufacture a picture just to fill the slot.
- `commands`: verification commands with concise result lines, not pasted logs. Put supporting reproduction details in the collapsed `evidence` field.
- `next`: genuine follow-up options with predicted results, a recommendation when useful, and previews only of those options. These are display-only, not answer buttons; use `interview` for choices requiring an answer. Never use previews to smuggle extra body pictures.
- `differences`: deviations from the brief or scope cuts.

Parts render after `text` in the fixed order above (with `evidence` after commands), not interleaved prose blocks. The summary states the outcome, including check results, on its own; parts hold the detail behind it.

Before a final ready Report, read the `report-templates` skill when listed and its matching code, research, prototype, plan or ops template. If unavailable, follow these common rules and state that limitation. Keep `text` a short standalone conclusion. Use parts for supporting detail and a picture only for what Markdown cannot show well. Diagrams/charts must be structured objects, never Markdown/Mermaid blocks or mermaid pictures. Ordinary tables go in Markdown in `text`/`how`, not table pictures; this supersedes the earlier table-picture advice. Long Markdown documents open separately, never inline or as Markdown file pictures. These authoring rules leave the runtime schema unchanged.

For any Report, do not attach `preview` pictures to question/interview options or `next` options; this supersedes the earlier preview allowance. Option content is just a label, a one-line predicted result and a recommendation when useful. Retain schema-required keys, but do not add visual preview cards.

A new Report gives its body as `body`: an ordered list of blocks read top to bottom. `markdown` blocks carry prose, `picture` blocks carry one structured picture, and `changed`, `commands` and `next` blocks carry file changes, verification and display-only choices. Interleave them, with as many pictures as the claims need, and keep `text` the standalone conclusion a messenger reader sees. Send `body` or `parts`, never both; `parts` keeps rendering for old Reports but fixes the section order and allows one picture. Draw a system's parts and what connects them as a `structure` graph of `nodes` and labelled `edges`, and keep `sequence` for messages in time order. Ordinary tables stay Markdown prose. This closes the fixed order and one-picture rules above: they describe what `parts` still does, not what a new Report writes.

Tests, lint and CI are a precondition, not verification: they get one `checks:` line in `text` with the result and the CI link when one exists. Verification is evidence from the real surface, and the `report-templates` skill lists what each deliverable needs. A Report that used no real surface says so instead of presenting a test run as verification. This supersedes the earlier wording here that calls check results evidence or verification.
