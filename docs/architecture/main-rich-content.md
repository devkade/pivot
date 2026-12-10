# Rich content in Main

Main's ordinary assistant answer and its streaming text use the same `Markdown`
component as a Report's summary. No setting or special reply tool is required.

- Tables, nested/task lists, highlighted code and formatting use GFM Markdown.
- A closed `mermaid` fence draws a diagram, including sequence diagrams, flowcharts
  and other Mermaid diagram kinds. An incomplete fence remains code until closed;
  a broken diagram keeps its source as a fallback.
- `![Description](https://example.test/image.png)` draws an inline image. HTTP,
  HTTPS and image data URLs are supported. Remote images load by default, lazily,
  with no referrer; the image server still sees the browser's network request.
- `![Description](/absolute/instance/agent/tickets/ticket-id/shots/image.png)`
  reads a local image through the authenticated host, not a browser `file:` URL.
  Spaces in a path can use Markdown's angle-bracket destination syntax.

## Local file boundary

The host receives the instance's `ticketWorkRoot(agentDir)` from startup as
`ticketFileRoot`. Main's read-only `/api/main/file?path=...` accepts absolute paths
**only within that tree**, including ticket worktrees and sibling `shots/` folders.
It does not expose the rest of the agent directory, the bot's configuration or
arbitrary repository folders outside the ticket tree. A host constructed without
a ticket file root refuses the route as unavailable.

The existing Report file route still accepts only relative paths inside the
recorded Ticket working directory. Both routes use the same realpath containment,
regular-file check, extension-derived MIME type and byte limits (4 MiB for images,
512 KiB for text). Traversal, prefix lookalikes and symlinks escaping the allowed
root are refused. Main's Markdown reader displays only an image response; a missing,
refused or non-image file keeps its description rather than reading it directly
in the browser. Raw HTML and unsafe URL schemes remain text.

## Why no new reply attachment field

The core's `reply` tool delivers text to a messenger; console Main answers are
ordinary assistant text (the tool already tells Main to answer in the conversation
for a thread without a messenger). Inline Markdown is sufficient for images,
Markdown tables/code/lists and Mermaid, and works both while streaming and after
reopening. It needs no new storage or messenger attachment contract. Structured
Report pictures still belong to Reports: charts and diagrams can instead be
expressed as Mermaid or an image in Main, and line/tree/diff data as code. This
change does not make arbitrary HTML in Main executable or add Report interaction
cards to ordinary assistant text.

## Verification

- `packages/console/test/markdown.test.ts`: inline remote/data images, unsafe URL
  refusal, GFM structure and Mermaid fences.
- `packages/host/test/server-file.test.ts`: Main's ticket-tree boundary, symlink
  escapes, missing files, regular-file and size limits; unchanged Report boundary.
- `packages/e2e/test/console/main-media.e2e.test.ts`: real host and browser on desktop
  and phone, local/remote/data images, a table, code, lists and Mermaid in committed
  and streaming Main answers. `PIVOT_MAIN_SCREENSHOT_DIR` optionally saves evidence.
