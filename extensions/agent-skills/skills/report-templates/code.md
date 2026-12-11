## Code Report

1. Conclusion — `text`: what was requested, what changed and why, verification outcome, and PR link/state (or say no PR was requested or opened). Keep this standalone and short.
2. Request/scope — a `markdown` block, only when the conclusion needs context.
3. Approach/design — a `markdown` block: design and reasons. When relationships are the main evidence, a `picture` block beside the sentence that reads it: a `structure` graph of `nodes` and labelled `edges`, or a `sequence` when the order of messages is the point. Never embed diagrams in Markdown blocks or use a Markdown file picture; link long documents for opening separately.
4. Changes — a `changed` block: lines with reasons, and affected paths as files. If no files changed, say so in `lines` and use an empty file list. A diff or tree picture may sit beside it when it explains more than the lines do.
5. Verification — a `commands` block with commands and concise results; `evidence` for reproduction details, measured results and checks not run. Put an ordinary check matrix in Markdown in a `markdown` block, not a table picture.
6. Remaining — a `markdown` block for the PR state and what still needs approval, and for scope cuts; a `next` block only for genuine display-only follow-up options with predicted results. Do not invent choices for a single pending review. Ask needed decisions through `interview`, not `next`, and do not report ready with an open question.
