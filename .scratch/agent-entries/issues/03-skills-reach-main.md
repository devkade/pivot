# Skills reach Main once it can open one

Status: ready-for-agent
Type: task
Blocked by: 01

## What

`skills` renders only in a conversation with a tool that can open a skill (issue 01). Main has none: its tools are the
period tools and the read tools over Pivot's own state. Decide with the owner which of these, then build it:

1. a main-scope entry of `@pivot/coding-tools` giving Main `read` (and nothing else);
2. a Main `skill` tool (`.scratch/skills/issues/03`, deferred by the operator in 2026-11-11);
3. neither: the section stays silent in Main, and skills reach it only through the Executor.

## Done when

Whatever is chosen is recorded in `.scratch/agent-entries/spec.md`'s Open section, and a test shows the `skills` section
appearing in exactly the conversations that can open one.
