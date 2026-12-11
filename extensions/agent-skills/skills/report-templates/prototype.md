## Prototype Report

1. Conclusion — `text`: what can be tried, clickable links to open it, and whether it is a prototype rather than a shipped feature. Never hide the entry link in a table.
2. Request/scope — a `markdown` block: the experience or hypothesis tested.
3. Approach/design — a `markdown` block: the flow and key design choices, with a `picture` block as a `structure` graph of the steps and what leads to what when flow is stronger evidence than screens. Keep the graph's edges labelled with what moves the user forward.
4. Changes — a `changed` block: files and reasons for code or artifact changes. Show before/after screens in a `picture` block of type `file` (image), labelled and stacked vertically for phone reading; do not use option previews as a screenshot gallery. Use structured objects for diagrams, not Markdown/Mermaid blocks or Markdown file pictures; ordinary tables go in Markdown prose, not table pictures; link long design documents for opening separately. If no before state exists, show the current screen and say so.
5. Verification — a `commands` block with build and interaction checks and results; `evidence` for tested flows, viewport sizes and checks not run. Clearly name synthetic data, mocked dependencies and untested interactions.
6. Remaining — a `markdown` block for the key limitation and what is synthetic or not built, and for gaps from the brief; a `next` block for real options with predicted results when useful. An approval needed to ship is not implied by ready.
