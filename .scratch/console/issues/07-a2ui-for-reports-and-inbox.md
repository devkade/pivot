# Console: A2UI as the way Executors draw reports and Inbox choices

Status: needs-triage
Type: research

## Why

The owner asked about A2UI (https://a2ui.org/) in the Discord #cataly channel on 2026-11-28 and asked for it to be recorded. The console direction already puts show-me reports inside the session and turns their decision part into Inbox items with options and previews (prototypes v11-v13). A2UI is a protocol for exactly that: an agent describes an interactive UI from a fixed component catalog, and the client draws it with its own components.

## What A2UI is (from a2ui.org, the overview and the macros guide)

- An open-source generative UI framework. The agent emits a compact UI description; the Agent SDK validates it against a `catalog.json` of allowed components and sends wire messages; a client renderer (React, Lit, Angular, Flutter, SwiftUI, Jetpack Compose, community renderers) draws it inside a region called a surface.
- Wire messages: `createSurface`, `updateComponents` (layout), `updateDataModel` (values), and `action` back to the agent when the user presses a control. Transports: AG-UI, A2A, MCP, WebSockets.
- The model composes the layout per request, but only from catalog components, so nothing executable reaches the client and the look stays the app's own.
- Consistency tools: `@macro` (a server function expands one model call such as `FlightCard(...)` into a fixed component tree, "to keep layouts consistent across turns"), updating an existing surface instead of redrawing it, and static payloads authored in advance.

## How it could map to Pivot (lead's assessment, not decided)

- A Pivot report catalog: `Report` macro with the owner's fixed order (how it was done, what changed, a diagram, next choices with predicted results), and parts such as `FileTreeDiff`, `CallTreeDiff`, `SequenceDiagram`, `CommandOutput`, `Screenshot`, `OptionWithPreview`, `Divergence`. The Executor fills content; the macro keeps the shape identical every time, and validation enforces it.
- An Inbox item is a surface; choosing an option sends an `action` that Main or the Executor receives. Ready and question cards update their surface instead of being redrawn.
- The same surface could render in the web console and a later phone client.

## Open questions

- Executors run on Pi: the A2UI skill would go into the Executor prompt (pinned by hash, AGENTS.md rule) and the SDK compiler would sit in the core or the host. Which side, and is there a TypeScript Agent SDK that fits (the site lists TypeScript, Python, Dart)?
- Discord carries text: a surface needs a text fallback (today's show-me Markdown) for the Thread.
- Does this replace the Markdown-with-fences convention from `.scratch/agent-manager-lessons/issues/01-ready-carries-evidence.md`, or sit beside it?
- Cost and latency of the extra output; offline rendering without a CDN.

## Not in scope

No implementation and no prototype change in this issue.
