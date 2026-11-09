# Add skill loading: shared source and the Built-in Executor

Status: wontfix
Superseded by: `.scratch/builtin-executor/issues/01-skills-from-configured-paths.md`

## Decided (grilling, see `.scratch/layout/decisions.md`)

- Paths: Main `bot/.agents/skills/`, Executors `agent/.agents/skills/`. One loader takes the role.
- `loadSkills({ cwd, skillPaths: [<agent>/.agents/skills], includeDefaults: false })` for the Built-in Executor.
- Decision 1 below is answered by this. Decision 2 is answered: re-read per request (R3-2). Decisions 3-7 still apply.

Text further down that names other paths (`config/skills`, `agent/skills`, `bot/skills/main`, `agent/workspace`) is superseded by this section.
Type: task

## What to build

The shared part first: a skills source with **one directory per role**, `<PIVOT_HOME>/bot/skills/` for Main and `<PIVOT_HOME>/agent/skills/` for Executors (see the spec's section on why), loaded by one function that takes the role. Then the Executor wiring below. Main's wiring is issue 02, which reuses the loader and the list renderer.

The Built-in Executor's profile gets a `skills` section built from pi's public `loadSkills` and `formatSkillsForPrompt`, so an Executor Session sees the skills in the configured directories and can read a `SKILL.md` when one applies.

## Decisions to take while building (record each)

1. **Paths.** Start with `<PIVOT_HOME>/agent/skills/` only for the Executor. Do not search the workspace or the Ticket folder. Setting names (for example `instructions.skills` as a list of absolute directories, like `instructions.projects`) only if a path outside the instance is needed. Never search upward from the work directory: it starts empty (ADR 0013 rejected that search for `AGENTS.md`).
2. **When it is read.** Fixed at conversation creation, or per request. Fixed keeps a Ticket under the skills it started with and keeps the prompt cache stable; per request picks up a new skill mid-Ticket. Say which and test it.
3. **Reach.** The Executor's `read` tool must be able to read the skill's `SKILL.md` path (it may be outside the work directory). Check it; do not assume.
4. **Dependency.** Declare `@earendil-works/pi-coding-agent` where it is imported. Read what importing it pulls in: Pots notes pi's entry also loads its terminal interface (about 0.3 s and 20 MB once at start), which matters for a long-running host.
5. **Diagnostics.** `loadSkills` returns diagnostics (bad frontmatter, name clashes). Log them, as Batty does with `console.warn`; do not fail the Ticket.

6. **Trust and scope (from Ultimate).** Do not load skills from the Ticket's work directory unless the operator named that directory. Do not read pi's `~/.pi/agent/skills` or the shared `~/.agents/skills` by default; if wanted, the operator links or lists them. Record the choice, and say in `npm run instructions` which source each skill came from. See `.re0/research/ultimate.md` section 6.
7. **Opt-out per skill.** Decide whether `disable-model-invocation` (frontmatter, supported by pi's loader) leaves a skill out of the prompt list.

## Acceptance

1. A skill placed in the configured directory appears in an Executor's first request and in `npm run instructions`; a skill in an unlisted directory does not.
2. An Executor reads the skill's file and follows it in a test with the fake model (no live model needed to show the section and the read).
3. The filtered shell environment is unchanged (ADR 0008): a skill that asks for `env` shows the same filtered environment as without.
4. A Ticket that Resumes after a restart has the skill list the decision in 2 says.
5. `npm run check:deps` passes with the new dependency declared.

## Out of scope

How Main receives a skill (issue 02); skills an Executor writes (its work directory is not durable storage); managing the skills of an external Executor, which has its own system.
