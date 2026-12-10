## Prototype Report

1. Conclusion — `text`: what can be tried, clickable links to open it, and whether it is a prototype rather than a shipped feature. Never hide the entry link in a table.
2. Request/scope — `how`: the experience or hypothesis tested.
3. Approach/design — `how`: the flow and key design choices; use sequence or structure as the one picture only if flow is stronger evidence than screens.
4. Changes — `changed`: files and reasons for code or artifact changes. Prefer one `picture` of type file (image) containing labelled before/after screens stacked vertically for phone reading; do not use option previews as a screenshot gallery. Use structured objects for diagrams, not Markdown/Mermaid blocks or Markdown file pictures; ordinary tables go in Markdown in `how`, not table pictures; link long design documents for opening separately. If no before state exists, show the current screen and say so.
5. Verification — `commands`: build and interaction checks with results; `evidence`: tested flows, viewport sizes and checks not run. Clearly name synthetic data, mocked dependencies and untested interactions.
6. Remaining — `text`: the key limitation; `differences`: what is synthetic or not built, and gaps from the brief; `next`: real options with predicted results when useful. An approval needed to ship is not implied by ready.
