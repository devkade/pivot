# Load skills from configured paths, with an allow list

Status: resolved
Type: task
Blocked by: layout/02 (`agent/.agents/skills/`)
Supersedes: `.scratch/skills/issues/01`

## What

The host builds a Durable extension (for example `pivot.host.executor-resources`) and the Built-in Executor's profile includes it. Its `skills` section is rendered on every request (R3-2 b): load skills from `executors.builtin.skills.paths` with pi's defaults off, keep those named in `include` (and every skill in `agent/.agents/skills/`, unless the task decides otherwise), resolve name clashes in path order (`agent/` last, so it wins), and render name, description and path.

Default config: `paths: ["~/.agents/skills", "<PIVOT_HOME>/agent/.agents/skills"]`, `include: []`. `~` is the real user's home, read by the host; the Executor's shell keeps `HOME=agent/home`.

## Acceptance

1. A skill in `agent/.agents/skills/` and an allow-listed skill from `~/.agents/skills` appear in the Executor's request; a skill from `~/.agents/skills` that is not listed does not.
2. Adding a skill while a Ticket runs shows it at that Ticket's next request.
3. The Executor's `read` opens a listed `SKILL.md` outside its cwd (not verified yet; if it cannot, decide how).
4. `npm run instructions` prints the Executor's skill list with each skill's source path and any load warnings.
5. The filtered shell environment (ADR 0008) is unchanged.
6. Report the measured prompt size of the skill section for the default config and for an example allow list.
7. `npm run check` (including `check:deps`) passes; the core does not import pi-coding-agent.

## Answer

Shipped. `packages/host/src/skills.ts` loads `SKILL.md` files, keeps the Executors' own `agent/.agents/skills/` and only the names listed in `include` from `~/.agents/skills`, and a later path wins a clash so the agent's copy wins. Nothing on the shared side is even read when `include` is empty, so the default config costs one directory listing per request. `formatSkillsForPrompt` renders a lead line and one line per skill (name, description, path); the host passes it to the core as `BuiltinExecutorOptions.skills`, which the built-in extension renders as a `skills` prompt section on every request.

- A skill added while a Ticket runs appears at that Ticket's next request: the renderer is called per request (`builtin-resources.test.ts`).
- `npm run instructions` prints `== executor skills ==` with each skill's source (`agent` or `shared`) and its path, plus load warnings.
- The Executor's `read` opens a listed `SKILL.md` outside its cwd: measured while testing images, a `read` of an absolute path outside the Ticket's cwd returns the file. Nothing special was needed.
- Shell environment unchanged: the skills section is prompt text and touches no environment.
- Prompt size: the default config renders no section (no skills allowed, the agent directory empty). With the two fixtures in `skills.test.ts` the section is 3 lines, under 1 KB. A full `~/.agents/skills` allow list is the operator's choice; the text is one line per skill (about 100-150 characters each), so 10 skills is roughly 1.3 KB, about 350 tokens.
- `check:deps` passes: the core reads no skills and no files; the host owns the paths.
