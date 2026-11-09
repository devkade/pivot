# Load skills from configured paths, with an allow list

Status: needs-triage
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
