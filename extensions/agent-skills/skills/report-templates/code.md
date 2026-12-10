## Code Report

1. Conclusion — `text`: what was requested, what changed and why, verification outcome, and PR link/state (or say no PR was requested or opened). Keep this standalone and short.
2. Request/scope — `how`: the boundary of the change, only when the conclusion needs context.
3. Approach/design — `how`: design and reasons. If relationships are the main evidence, use the one `picture` as a structured sequence or structure object. Never embed diagrams in Markdown blocks or use a Markdown file picture; link long documents for opening separately.
4. Changes — `changed.lines`: changes with reasons; `changed.files`: affected paths. If no files changed, say so and use an empty file list. A diff or tree may be the one picture when it explains more than a diagram.
5. Verification — `commands`: commands and concise results; `evidence`: reproduction details, measured results and checks not run. Put an ordinary check matrix in Markdown in `how`, not a table picture. Reserve the picture for diagrams or other evidence Markdown cannot show well.
6. Remaining — `text`: PR state and what still needs approval; `differences`: scope cuts; `next`: genuine follow-up options with predicted results, only when there are options. Do not invent choices for a single pending review. Ask needed decisions through `interview`, not `next`, and do not report ready with an open question.
