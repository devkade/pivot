## Plan Report

1. Conclusion — `text`: recommended plan, intended outcome and approval needed to start the proposed work. A plan Report proposes work; it does not implement it.
2. Request/scope — a `markdown` block: goal, boundaries and exclusions.
3. Approach/design — a `markdown` block: sequencing rationale and dependencies that need explanation. Lead the body with the plan table (from item 4) when it is the visual evidence, or a `picture` block showing the dependency graph as a `pele` picture with Mermaid-syntax source and labelled arrows; use `{kind:"markdown", text:"why", visualEvidence:"unavailable"}` when no truthful visual exists.
4. Planned changes — a `markdown` block with a PR-plan table, one step per row: step, branch, scope (files or areas), depends on, done when. Keep cells short; explain long acceptance criteria outside the table. Do not use a table picture. Link long planning documents for opening separately. Do not add a `changed` block for work merely proposed.
5. Verification — `evidence`: facts checked to make the plan feasible and assumptions still unverified; a `commands` block only for commands actually run, not future commands disguised as results.
6. Remaining — a `markdown` block for decisions for the person, the recommendation and deferred scope. A choice the plan itself depends on requires `interview` before ready; approval to start the settled plan can remain in `text` after ready. Use `next` only for display-only follow-up options with predicted results, not as answer buttons.
