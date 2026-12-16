## Research Report

1. Conclusion — `text`: answer to the question, confidence and recommendation, with the most important uncertainty.
2. Request/scope — a `markdown` block: question, coverage and exclusions.
3. Approach/design — a `markdown` block: method and sources as clickable links, distinguishing observation from inference.
4. Findings — lead the body with the finding's visual: a structured `chart` when comparing numbers, a `pele` source diagram when what connects to what is the finding, or a short comparison table in a `markdown` block for qualitative differences (explanations and source links outside cells). Do not use a table picture. Lead with `{kind:"markdown", text:"why", visualEvidence:"unavailable"}` only when no truthful visual exists. Never hide a diagram in a Markdown block or a Markdown file picture. Link long research documents for opening separately. Use a `changed` block only if files were produced, with their paths and reasons.
5. Verification — a `commands` block for commands actually run; `evidence` for source corroboration, dates, sampling limits and uncertainty. Do not present synthetic examples as research findings.
6. Remaining — a `markdown` block for the recommendation and its main limitation, and for unanswered scope; a `next` block for real follow-up options with predicted outcomes when useful. Decisions needing an answer use `interview` before ready.
