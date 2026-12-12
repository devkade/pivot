## Ops Report

1. Conclusion — `text`: before/after state, whether the requested outcome holds, and the main remaining risk.
2. Request/scope — a `markdown` block: target and authorized boundary, without credentials or private machine details.
3. Approach/design — a `markdown` block: intervention and why it was chosen, including rollback when relevant. A `sequence` picture fits ordering between a few actors; a `structure` graph fits what connects to what, such as which probe depends on which service.
4. Changes — a `changed` block if files changed, with paths and reasons; otherwise describe state transitions in prose. Put an ordinary before/after table in Markdown prose, not a table picture. Keep diagrams in structured objects, never Markdown/Mermaid blocks or a Markdown file picture. Link long runbooks for opening separately.
5. Verification — the command with its real output in `commands`, or a terminal recording, per `SKILL.md` § Verification; `evidence`: observations before and after, how the target was identified, and what was not verified. A successful command alone is not proof that the service recovered, and tests and CI are the one `checks:` line in `text`, not verification. Never manufacture health evidence.
6. Remaining — a `markdown` block for residual risk, approval still needed and scope cuts; a `next` block for genuine follow-up options and predicted results when useful. Ask decisions through `interview` before ready. Ready does not authorize deployment or further state changes.
