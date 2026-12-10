## Ops Report

1. Conclusion — `text`: before/after state, whether the requested outcome holds, and the main remaining risk.
2. Request/scope — `how`: target and authorized boundary, without credentials or private machine details.
3. Approach/design — `how`: intervention and why it was chosen, including rollback when relevant.
4. Changes — `changed` if files changed, with paths and reasons; otherwise describe state transitions in `how`. Put an ordinary before/after table in Markdown in `how`, not a table picture. Use the optional `picture` for a structured chart comparing numbers or a sequence showing operational ordering when Markdown cannot show it well. Never hide diagrams in Markdown/Mermaid blocks or a Markdown file picture. Link long runbooks for opening separately.
5. Verification — `commands`: real checks and concise results; `evidence`: observations before and after, how the target was identified, and checks not run. A successful command alone is not proof that the service recovered. Never manufacture health evidence.
6. Remaining — `text`: residual risk and approval still needed; `differences`: scope cuts; `next`: genuine follow-up options and predicted results when useful. Ask decisions through `interview` before ready. Ready does not authorize deployment or further state changes.
