# Skills a role must read versus skills it may pick

Status: needs-triage
Type: grilling

## Why

Today an Executor sees a list of skill names and descriptions and reads one when it judges it relevant. Some procedures should not depend on that judgment: a reviewer that skips the review procedure produces the failure in `04` (a "met" label over contrary evidence). Soulstream marks some skills as "always load before X" in their descriptions and names them in delegation prompts; it does not enforce them in code.

## Options (not decided)

- **Discoverable only.** Every skill is listed; the agent picks.
- **Required per role.** Each role (Executor, reviewer, builder; Main once it has skills) has a short list the prompt names by path and tells the agent to read first. Prompts are hash-pinned, so naming a skill there is a measured change.
- **Enforced.** The host injects a required skill's body into the role's context instead of relying on `read`.

## Open questions

1. Which roles exist on main when this is decided? Reviewer and builder prompts are on `feat/agent-roles`, not main.
2. If required skills are injected, how does that interact with prompt pinning and the prompt cache?
3. Does telemetry (`07`) flag a Ticket whose role skipped a required skill?
