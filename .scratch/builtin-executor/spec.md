# Strengthen the Built-in Executor

Status: needs-triage

## Why

The operator chose to build on the Built-in Executor (durable, in the core's Harness) rather than an external pi-coding-agent process: it keeps per-tool replay rules and exactly-once submissions, and Pivot extensions can add tools to it as Durable extensions (`definePivotExtensionFacet(extension, { durable })`, `extension-api/src/chord.ts`). pi-coding-agent extensions cannot run in a Harness; what carries over from pi is resources (skills, `AGENTS.md`), MCP configuration and codemode.

## Today (read in code)

- Tools: `bash` (filtered environment, ADR 0008), `read` (created without image options), `write`, `edit`; the core's `report` and `handback`. pi-durable's `tools` export has these four and image helpers only.
- Instructions: `executor.md` (3 lines) and `self-check.md`, hash-pinned; the host's instruction layers.
- Self-check: a run that ends without a Report gets two nudges, then a `failed` Report (`builtin-self-check.ts`).
- Config: `executors.default`, and the built-in Executor's own block at `executors.builtin` (issue 04).
- Resources: skills from `executors.builtin.skills` (issue 01), image downscaling in `read` (issue 02), Durable extensions named in config (issue 03), codemode behind `executors.builtin.codemode` (`.scratch/codemode/issues/01`).
- Missing: MCP, subagents (issue 05, a decision).

## Phases

1. **Resources** (issue 01): skills from configured paths with an allow list (S1-S3 in `.scratch/layout/decisions.md`); `agent/AGENTS.md` already comes from the instruction layers.
2. **Tools** (issues 02, 03): image downscaling in `read`; Durable extensions named in config. codemode is `.scratch/codemode/issues/01`; MCP follows it.
3. **Config** (issue 04): one `executors.builtin` block.
4. **Subagents** (issue 05): decide first.

Order: after the layout change (`agent/tickets`, `agent/AGENTS.md`); then 01 with 02; then 03 with 04; then codemode; then 05.

## Not in scope

pi-coding-agent extensions; `grep`/`find`/`ls` tools (`bash` covers them); growing `executor.md` (hash-pinned and eval-measured; new abilities are described in sections and tool descriptions).

## Proposed, not confirmed

- B1: use pi-coding-agent's public `loadSkills` and `formatSkillsForPrompt` (Batty's way) in the host, not a hand-written loader. Measure the host's start cost it adds.
- B2: an extension named in config but not registered is skipped with a warning and a Health entry, not a start failure (ADR 0011: a missing capability is a state).
- B3: this spec covers phases 1-3 as tasks and phase 4 as a decision.
