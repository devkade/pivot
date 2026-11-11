# Let Executor Sessions load Agent Skills

Status: needs-triage

## Decided (grilling, see `.scratch/layout/decisions.md`)

- Main's skills: **deferred.** Main gets no skills for now. If added later: `<PIVOT_HOME>/bot/.agents/skills/`, read by the host, delivered through a `skill` tool (issue 02, option 1).
- Executors' skills: `<PIVOT_HOME>/agent/.agents/skills/` plus allow-listed skills from `~/.agents/skills` (S1-S3). The Built-in Executor loads them with explicit paths and pi's defaults off. Implementation moved to `.scratch/builtin-executor/issues/01`.
- No copy of skills into each Ticket folder.
- R3-2: the Executor's skill list is re-read on every request (as Pots and Batty do). A skill written during one Ticket appears in others at their next request; the prompt cache misses when the list changes. Accepted.

Text further down that names other paths (`config/skills`, `agent/skills`, `bot/skills/main`, `agent/workspace`) is superseded by this section.

## Goal

Both the Main Session and Executor Sessions can load Agent Skills (a folder with a `SKILL.md`), each with its own set. This is a capability to add, not a question of whether to. The open items below are how, not whether.

A skill is a written procedure, not a work tool, so it does not conflict with ADR 0001. Main-only skills would hold how Main should do its own job: how to write a self-contained brief for `create_ticket` for a given kind of work, how a status answer reads, how to word a question for a person in a given messenger, what a team's channels expect. Executor-only skills hold how to do the work. The operator writes both; the two sets live in separate directories so one role never sees the other's.

## Why

Skills hand an agent a reusable procedure without growing the base prompt. Pots and Batty both load them. I found no skill handling in Pivot's `packages` or `extensions` source (searched, read, not run), and Pivot's own tree has no `@earendil-works/pi-coding-agent` in `node_modules` or in any `package.json`.

## How the two load skills (code read this session)

| | Pots | Batty |
|---|---|---|
| Mechanism | pi's `DefaultResourceLoader` plus `buildSystemPromptSections`, imported from a private path inside pi (`piModule("./core/system-prompt.js")`); a code comment says it must be revisited when pi is upgraded (`src/agent/resources.ts`, `models.ts`) | pi's public exports `loadSkills` and `formatSkillsForPrompt` (listed in pi-coding-agent 1.5.0's `index.d.ts`) with explicit paths and `includeDefaults: false` (`src/server/resources.ts`) |
| Where it looks | pi's own places: `~/.pi/agent/skills`, `~/.agents/skills`, `.pi/skills` and `.agents/skills` of the working directory and the folders above it, pi settings and packages. Shared with the pi CLI | `<data root>/.batty/skills`, `<cwd>/.batty/skills`, and the assistant workspace's `.batty/skills` and `skills`. Pi's defaults are off |
| How it reaches the model | a `<skills>` prompt section, rebuilt before each request; "new ones show at the next request" | a Durable extension `section("skills", …)`, rendered per request from the agent's cwd |
| Writing | the bot may write one into `~/.agents/skills/<name>/SKILL.md` | not stated |

Batty's way is the closer fit for Pivot: it needs only public pi exports, controls the paths, and uses the same Durable `section(...)` call the Built-in Executor already uses for its self-check text (`builtin-executor.ts`, `section(SELF_CHECK_SECTION_KEY, …)`).

## What Pivot would change

- Add `@earendil-works/pi-coding-agent` as a declared dependency of the package that loads skills (not left to a transitive install; `check:deps` rules apply). Verify the installed version matches the pi 1.5.0 pin.
- Add a `skills` section to the Executor's agent profile, rendered from `loadSkills({ cwd: workDir, skillPaths, includeDefaults: false })`.
- Choose the skill paths (see issue 01). Proposed (not decided), all inside the instance so ADR 0012 holds: `<PIVOT_HOME>/bot/skills/` for Main and `<PIVOT_HOME>/agent/skills/` for Executors, mirroring the existing split of `bot/` (Main and system) and `agent/` (Executor side). Why this split, see the next section. The workspace and the Ticket folders are never searched.
- Show the list in `npm run instructions` so an operator sees what an Executor would start with.

## Constraints

- ADR 0013: a skill is someone else's text, like a project `AGENTS.md`. It sits below the core layer and never replaces it.
- ADR 0008: the Executor shell is filtered; a skill can tell the agent to run a command, and the filtered environment is the only guard.
- **Main gets skills, with its own directory.** Main has no file or shell tools (ADR 0001): its tools are `create_ticket`, `deliver`, `reply`, `stop_ticket`, `retry_ticket`, `list_tickets`, `read_ticket`, `find_tickets` and `read_health` (`packages/core/src/tools.ts`). So Main cannot "read a SKILL.md" the way pi expects. How a Main skill's body reaches the model is the open design question (issue 02). Whatever it is must not give Main a way to read arbitrary files.
- **Main's instruction text is measured.** `packages/core/instructions/main.md` is pinned by a wording-hash test, and the fan-out evals measure it as written (ADR 0013). A skills section for Main is additional text. With no Main skills configured, the section must render nothing, so Main's prompt stays byte for byte as it is today.
- **Skills rank below the core layer.** A Main skill cannot override a rule of `main.md`, for example the rules that only a person withdraws a ticket's mandate, or that a Ticket's result is passed on only after a report. State this in the Main skill section's own text and test one conflict case.
- **Main's conversation is long-lived.** Its instructions are re-applied on every open (ADR 0013). Decide whether its skill list is too (so a new skill reaches Main at the next restart) or is fixed at creation like an Executor's.
- A Ticket's conversation is durable. Decide whether its skill list is fixed when the conversation is created (as Executor instructions are, per ADR 0013) or re-read each request (as Pots and Batty do).

## Two more references (read later; see `.re0/research/ultimate.md`, `dori.md`)

| | Ultimate (docs read; code not read) | Dori |
|---|---|---|
| Sources | clone `skills/`, project `.pi/skills/`, `~/.ultimate/skills/`, then, **only once the project is trusted**, the project's `.agents/skills/` and `.ultimate/skills/`; a later scope overrides an earlier skill of the same name | no loader of its own (not read); the agent harness (omo) loads skills. `dori-mode` is itself a skill that serves as the operating contract |
| Reading Pi's and shared folders | **does not**: `~/.pi/agent/skills` and `~/.agents/skills` "belong to other agents"; a skill is linked into `~/.ultimate/skills/` to use it | not applicable |
| Prompt | each agent's system prompt lists name, description and path after the project context; the agent reads `SKILL.md` when a task matches; `disable-model-invocation: true` leaves one out of the list | not read |
| User entry | `/skill:name request` or the command palette; the body is sent in pi's `<skill>` block ahead of the request | not read |
| Visibility | an Info tab lists each skill with its scope, what it overrides and pi's load warnings; reading a `SKILL.md` shows as `skill <name>` in the transcript | not read |
| Trust | project resources that run code stay off until the user chooses the project (`ProjectTrustStore`, `~/.ultimate/trust.json`) | not applicable |

What this adds to the decision:

- **Trust is part of the design.** A skill can tell an agent to run commands. Ultimate does not load a project's skills before a person says yes. Pivot's analogue is that a directory named in config (`instructions.skills`) is the operator's choice, and a directory inside a Ticket's work directory is not; decide whether the work directory's `.agents/skills` is loaded at all (issue 01, decision 1).
- **Do not read other agents' skill folders by default.** Ultimate reads neither pi's nor the shared folder; Pots reads both. Pivot's default should name one of these on purpose.
- **List, not bodies.** Only name, description and path go in the prompt (the pi helper `formatSkillsForPrompt` does this); the body is read when needed.
- **A person can see what loaded.** `npm run instructions` already prints the composed layers; add the skill list with its source and warnings.

## Where the two directories live: bot/skills and agent/skills

```
<PIVOT_HOME>/
  bot/skills/<name>/SKILL.md     Main's skills. The host reads them; Main never opens a file
  agent/skills/<name>/SKILL.md   Executors' skills. Executors open SKILL.md with `read`
  agent/workspace/ ...           not searched for skills
```

The reason is who reads the file:

- **Main's skill body is delivered by the host** (a `skill` tool or an injected layer, issue 02). The host process reads `bot/skills/` itself, the same way it reads `SOUL.md` and `MAIN.md` from `bot/` at start (ADR 0013). Main needs no filesystem access, so `bot/` can stay unreachable for it.
- **An Executor reads a skill's `SKILL.md` at the moment a task matches**, with its own `read` tool. If the skills lived in `bot/`, the Executor would have to be pointed into `bot/`, the directory that holds `auth.json`, `pivot.sqlite` and the operator files. `shellEnv` already moves HOME to `agent/home` so tools do not wander there (ADR 0008). Putting the Executor's skills in `agent/` means the prompt never names a path under `bot/`.

What does not change:

- The Executor runs as the same OS user, so it can still write `agent/skills/`. A skill an Executor writes there would load in later Tickets: a persistent instruction channel. Treat `agent/skills/` as operator-provided; an Executor that adds one there is outside the design. Detecting it is a decision for issue 01 (a skill list recorded when the Ticket's conversation is created, with a warning when the list differs later, or hashes of each `SKILL.md`).
- A skill needed by both roles is a copy or a symlink in each directory. If that comes up often, add a third shared directory; not before.
- `agent/` is mode 0755 today (`bot/` is 0700). Skills are not secret, but the parent's mode decides who else on the machine can read the Executor's work; see the workspace issue.

## If the layout issue is accepted

`.scratch/layout` proposes `config/skills/{main,executor}/` as the source, with the Executor's skills copied into `agent/workspace/tickets/<id>/.skills/` when the Ticket's conversation is created (read-only). The Executor then never reads `config/`, and a skill it edits changes only its own Ticket. The copy works with the current `bot/`/`agent/` layout too; accepting it does not depend on the rename.

## Issues

- 01 Add skill loading to the Built-in Executor
