# A workspace folder the agent can use freely

Status: needs-triage

## Decided (grilling, see `.scratch/layout/decisions.md`)

- **No Workspace concept** (R4-3). `agent/` is the Executors' folder; the glossary gets no Workspace entry. The name section further down is superseded.
- A Ticket's folder is `agent/tickets/<ticketId>`; existing `agent/work/<id>` folders stay for their Tickets.
- `agent/` is trusted as a read source: its `AGENTS.md` and `.agents/skills/` apply to Executors.
- No reserved-names rule inside `agent/` (R4-4).

Text further down that names other paths (`config/skills`, `agent/skills`, `bot/skills/main`, `agent/workspace`) is superseded by this section.

## What this issue is about

A folder that belongs to the agent: it can create files, keep scripts, clone repositories, leave work between Tickets, with no one having made it for a specific Ticket. Not a project-selection feature. I misread this in the first draft of the issue and replaced it.

## Name: workspace

The folder is called **workspace**, as in Pots (`<bot folder>/workspace/`). "workspace" appears nowhere in Pivot's `GLOSSARY.md`, the ADRs or the architecture overview (searched), so the word is free.

| Term | Meaning in Pivot | Path today or proposed |
|---|---|---|
| **workspace** | the agent's own long-lived folder: scripts, clones, notes and results it keeps across Tickets. Created at start, mode 0700. One per Pivot instance | proposed: `<PIVOT_HOME>/agent/workspace/` (`agentDir` is `<PIVOT_HOME>/agent`, `paths.ts`) |
| **work directory** | the per-Ticket directory an Executor Session starts in (existing term in the glossary: "Its Executor work directory") | `<PIVOT_HOME>/agent/work/<ticketId>` |

Rules for the name:

- Say "workspace" only for the first. Never call the per-Ticket directory a workspace, and never use "workspace" for a Thread, a Source or a project; ADR 0005 and the glossary already own those words.
- Batty uses "workspace" for a chosen project directory with its own instructions and skills, and Ultimate uses "project"; Pivot's meaning follows Pots, not Batty. Where this issue quotes Batty's term, it says "Batty's workspace".
- If a decision adds the folder, add **Workspace** to `GLOSSARY.md` in the same change (with `_Avoid_: shared folder, working directory when it could be confused with a Ticket's work directory_`) and the environment instruction layer (ADR 0013) names it. Do not add the glossary entry before the decision.

## How Pots uses its workspace (code read, not run; `Crokily/pi-durable-bot`)

The folder is `<bot folder>/workspace/`, created at bot start with mode 0700 (`bot.ts`). Next to it in the bot folder, outside the workspace: `bot.json`, `AGENTS.md`, `responsibilities.md`, `notes.md`, `memory/`, `files/tmp/`, `bot.sqlite`. The workspace holds only what the agent makes.

| Use | How (file) |
|---|---|
| The agent's working directory | the Durable Harness is opened with `env: () => new NodeExecutionEnv({ cwd: workspace, shellEnv })` and the root conversation is configured with `cwd: workspace` (`agent.ts`). So `bash`, `read`, `write`, `edit` start there. Children use the same Harness environment and `children.ts` sets no cwd of its own, so they most likely share it (inferred, not run) |
| Where routine commands run | the gateway's `runCommand` is `NodeExecutionEnv({ cwd: workspace, shellEnv })` (`bot.ts` `commandRunner`), so a `pots routine add … --run <command>` runs in the workspace with `POTS_FROM` set |
| Where pi's context files and skills are found from | `openResources(workspace)` runs pi's resource loader from there. `AGENTS.md` is found by pi's walk from the working directory **up** through every parent: the bot folder's `AGENTS.md` is a parent of `workspace/`, and an `AGENTS.md` in `bots/` applies to every bot. Skills are found in `workspace/.agents/skills`, `workspace/.pi/skills` and the folders above. A test writes a skill under `workspace/.agents/skills` and sees it in the next request (`test/pi.test.ts`) |
| Where MCP servers are read from | `Mcp.open({ cwd: workspace, … })` reads `workspace/.pi/mcp.json`. `pots mcp` run inside the workspace treats the folder as trusted so it lists what the bot uses (`cli/mcp.ts`, `test/mcp.test.ts`); elsewhere pi's trust decides |
| A spill area for big tool results | a `call` result over 30,000 characters is written to `workspace/call-results/<taskId>.json` and the model gets the path and the first 4,000 characters (`agent.ts`) |
| Where relative paths resolve for memory checks | the memory guard and the age note resolve a tool's relative `path` against the workspace (`memory.ts` `toolPath(cwd, path)`), so a memory file named relatively is still recognised |
| What the agent is told | every agent's prompt says `Working directory: <path>`; the folder section says `workspace/: your working directory` (`prompt.ts`) |
| Retention | none. The gateway deletes only `files/tmp/` after 30 days; a behaviour test puts a 31-day-old file in `workspace/` and in `files/` and checks both are kept (`gateway.behavior.test.ts`) |
| Boundary | none. The prompt says the agent has all the user's permissions; the workspace is a default cwd, not a sandbox |

What Pots does **not** use it for: files people send (`files/tmp/`), memory (`memory/`), the database, personality and notes (bot folder), secrets (a separate `secrets/` folder). Pots' folder design puts everything the operator or the system owns beside the workspace and everything the agent makes inside it.

Unresolved: how the bot decides to trust its own workspace's `.pi/mcp.json` and skills. A comment in `cli/mcp.ts` says the bot reads that file whatever pi's trust.json says, but `bot.ts` passes `resources.projectTrusted()`, which asks pi's settings manager. A test shows the bot does read it. I did not find the line that makes the workspace trusted.

What this means for Pivot:

- Pots gets AGENTS.md and skills "for free" from pi's walk-up because the bot folder is the workspace's parent. ADR 0013 rejects upward search for Pivot's work directories (they start empty), so Pivot would have to name those inputs explicitly, as `instructions.projects` already does.
- The spill file (`call-results/`) is a pattern for oversized tool output; Pivot has not been checked for tool output that needs it.
- Routine commands run in the workspace, which ties this issue to the cron issue: a scheduled command needs a cwd that is not a Ticket's work directory.
- The retention test (an old file in the workspace survives, an old file in `files/tmp` does not) is a ready pattern for Pivot's retention extension.

## What exists in the other two (code read this session, not run)

| | Pots | Batty |
|---|---|---|
| The folder | `<bot folder>/workspace/`, created at start with mode 0700 (`bot.ts`: `mkdir(paths.workspace, { recursive: true, mode: 0o700 })`) | a directory directly under a configured root (`workspacesRoots`), chosen as the assistant workspace in settings; created through the UI or API (`workspaces.ts`); names cannot start with a dot or contain a separator |
| What runs there | the bot's working directory (agent `cwd`); routine commands run there (`commandRunner(paths.workspace, …)`); `.pi/mcp.json` and `.pi/skills`, `.agents/skills` are read from it; the bot's own pi resources are found from it | the main assistant's cwd, and the cwd of workers started in that workspace; a worker in another workspace has that workspace as cwd |
| Who owns what inside | the agent. The bot folder around it also holds `AGENTS.md`, `responsibilities.md`, `notes.md`, `memory/`, `files/tmp/`, `bot.sqlite` | the agent. Its `AGENTS.md` and `.batty/skills` or `skills` live in it; state lives separately in `<root>/.batty/` |
| Lifetime | permanent, one per bot, shared by the main agent and every child | permanent; the assistant workspace can be changed only while the assistant is idle (`changeAssistantWorkspace`) |
| Extra scope | none | one browser, profile and logins per workspace; workers in the assistant workspace get main's memory overview, others do not; project workers may delegate only inside their workspace |
| Boundary | none; the agent has all the user's permissions. The folder is a default cwd, not a sandbox | none; the docs say the guardrails are against accidental interference, not a security boundary |

The shared idea: one long-lived folder, the agent's default cwd, separate from the state files, with project context (`AGENTS.md`, skills, MCP config) found inside it.

## Two more references (see `.re0/research/dori.md`, `ultimate.md`)

| | Dori (files read) | Ultimate (docs read; code not read) |
|---|---|---|
| The folder | no single folder. Each lane has its own `cwd` stored in the lane record; the agent's free output goes to `~/.dori/runs/`, `research/` and `briefs/` (`deferred-work.md` states the rule "drafts under ~/.dori/runs/") | the project directory is the agent's working directory; its `.ultimate/` folder inside it holds the agent's own extensions, agents, skills and settings and is **committed with the project** |
| Separate state | `~/.dori/state/` and `lanes/` | `~/.ultimate/projects/<name>-<hash>/` (`state.sqlite`, `trace.sqlite`, `worktrees/`, `lander/`) |
| Per-job isolation | a lane's own herdr tab and cwd; no worktree unless the lane makes one (a merged PR's worktree is deleted the same turn the merge is read back) | each branch gets its own git worktree at `<home>/worktrees/<conversationId>`; location and creation can be configured (`isolates.worktree.{path,add,remove}`); requires a git repository with a first commit |
| Cleanup | a rule in the skill: delete a merged PR's worktree in the same turn | a landed branch's checkout is freed when concluded |
| Trust | the owner's account; no project trust step | `.ultimate/` of a project stays inert until the user chooses it |

What this adds:

- **Output that outlives the job needs a home.** Dori's `runs/` and `research/` have 80+ entries each, in a system whose agents are otherwise per-lane. That is evidence that a place for results beyond one job is needed.
- **Put the agent's own configuration inside the folder it works in** (Ultimate's `.ultimate/`) so it travels with the project. For Pivot that would mean per-project Executor instructions and skills live in the project directory, which ties this issue to the skills and personality issues.
- **Separate state from work.** Both Pots and Ultimate keep the database outside the folder the agent edits. Pivot already does (`pivot.sqlite` in `~/.pivot/bot`, work in `~/.pivot/agent/work`).
- **Per-job isolation uses a worktree** when the folder is a git repository. This is the concrete answer to "two Tickets in one project": Ultimate gives each branch its own worktree and has a configurable creation command for tooling that owns worktrees.

## What Pivot has (read)

- No such folder. The Built-in Executor's `workDir` is `<agentDir>/work/<ticketId>` (`builtin-executor.ts`, `compose.ts`: `workRoot: join(agentDir, "work")`), one per Ticket, created on demand. On this machine it holds seven Ticket directories under `~/.pivot/agent/work/`.
- `~/.pivot/agent/home` is the Executor's `HOME` (`agentHome` in `compose.ts`); it holds only tool caches (`.npm`, `.local`) here.
- Main has no work tools and no cwd (ADR 0001), so a Main workspace is out of scope.
- `instructions.projects` names directories for their `AGENTS.md` only; no Executor works in them.

## Constraints

- ADR 0008: the filtered shell does not change; a bigger folder does not widen the environment.
- A Ticket still needs its own directory to keep Tickets from writing each other's files. The workspace is a second place, not a replacement.
- Shared mutable state: two Executors in the workspace can overwrite each other. Separate before serializing: workspace read-mostly for scripts, per-Ticket directory for working files, unless a reason says otherwise.
- ADR 0012: the folder lives under `PIVOT_HOME`, so prod, dev and lab never share it.
- The workspace holds whatever an Executor leaves there, including secrets it printed. Say whether the retention policy extension kind covers it.

## If the layout issue is accepted

`.scratch/layout` places the root at `<PIVOT_HOME>/agent/workspace/` (unchanged from this spec's proposal) and moves everything operator- and machine-owned out of the folders an Executor is pointed at.

## Issues

- 01 Decide whether Pivot has a workspace, and what it holds (grilling)
