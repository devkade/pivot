# Decide whether Pivot has a workspace, and what it holds

Status: resolved
Type: grilling

## Question

Should Pivot have a **workspace** (the name follows Pots; see the spec), a long-lived folder beside the per-Ticket `work/<ticketId>` directories, that an Executor Session can use as it wishes: keep scripts, clone repos, leave notes for later Tickets? If yes, where, who can reach it, and how is it kept from being a shared-state hazard?

## Options

1. **None.** Per-Ticket directories only (today). An Executor re-clones and re-creates what it needs each time.
2. **A workspace, additive.** `<agentDir>/workspace/`, created at start with mode 0700 like Pots. Every Executor Session may read and write it; its own Ticket work still goes in `work/<ticketId>`. Project context (`AGENTS.md`, `.agents/skills`) found there ties into the skills issue.
3. **Per-Ticket work directory seeded from the workspace.** The workspace is a template or a cache (for example a clone), copied or worktree'd into `work/<ticketId>`. Avoids two Tickets writing one tree.
4. **The workspace is the work directory.** Every Ticket runs in it. Simplest and the one most likely to hurt; list the two-Tickets-at-once case before considering it.

5. **One tree: the workspace is the root, each Ticket's work directory is a folder inside it** (proposed in discussion). `<agentDir>/workspace/tickets/<ticketId>/` is the Executor's cwd, exactly as `work/<ticketId>` is today; everything else under `workspace/` is free for the agent and outlives Tickets. One word, one root path in the environment layer, one place to back up and to apply retention, and a Ticket still has its own directory. The Executor is told its Ticket folder and the workspace root and decides what is lasting.

Not recommended, and why: a **single shared cwd** for all Tickets (option 4). Ticket A and B write the same relative names, a stop or retention rule cannot remove one Ticket's files, a Resume has no folder that is its own, and files from one person's Thread sit beside another's. Pots does it because it has one conversation; Pivot's Executors are independent per Ticket by design.

Things option 5 still has to settle: where existing `work/<id>` directories go (the cwd is applied to the Ticket's conversation in `ticket-task.ts` `agentChangeFor`; check whether Resume re-applies it, because old tool results hold absolute paths); the plugin SDK's `Assignment.workDir` stays the Ticket folder, plus an optional workspace path for Executors that want it; retention differs per level (delete a Ticket folder N days after its Ticket ends, keep the root).

## Design sketch for option 5 (not decided)

```
<PIVOT_HOME>/
  bot/                         unchanged: operator and system files (config.json, auth.json, SOUL.md, pivot.sqlite, ...)
  agent/
    home/                      unchanged: the shell's HOME (tool caches)
    workspace/        0700     the root; created at host start
      tickets/<ticketId>/      the Executor's cwd; created on demand by workDirEnv
      <anything else>          the agent's own: scripts, clones, notes, results; outlives Tickets
    work/<ticketId>/           legacy: kept for existing Tickets, no new ones
```

Verified in code (read, not run): a Ticket's cwd is set once, when its conversation is created (`ticket-task.ts` line 79, `agentChangeFor` with `cwd: profile.workDir`); the other `configure` calls there set only the model. So Resume does not re-apply a path, and existing Tickets keep their `work/<id>` cwd. Moving new Tickets to `workspace/tickets/<id>` needs **no data migration**; the old directories stay where they are. Open check: the branch at line 75 (which configures only the model on an existing lane) was not read in full.

Changes it would need: `compose.ts` (`workRoot` becomes `agent/workspace/tickets`, and a `workspaceRoot` is created with mode 0700); the environment layer in `instructions.ts` (a generated fact: "Its workspace is X; each Ticket's folder is X/tickets/<id>"); `GLOSSARY.md`; nothing in `builtin-executor.ts` (its `join(workRoot, ticketId)` stays). The environment layer holds facts only ("not instructions", ADR 0013), so where the guidance "put what should last in the workspace" goes is a decision: the operator's `EXECUTOR.md`, or one sentence in the core `executor.md`, which is hash-pinned and eval-measured.

## Questions to settle

- **Who picks the cwd.** The Executor's `agentProfile.workDir` is set per Assignment by the executor plugin. Does the Built-in Executor keep `work/<ticketId>` as cwd and expose the workspace by a path in its instructions, or change cwd?
- **Concurrency.** What stops two open Tickets from editing the same file in the workspace? Convention in the Executor instructions, a lock, or git worktrees.
- **Secrets and retention.** Does the retention policy plugin kind in the glossary cover `workspace/`? What is deleted, and when? Pots deletes only `files/tmp` after 30 days and nothing else.
- **Resume and Recovery.** A Ticket that resumes must see the same files. Per-Ticket directory already does; the workspace is outside any Ticket's life.
- **Instructions.** Does the environment layer (ADR 0013) tell Executors the folder exists? It is generated, so it can state it without a file.
- **Hot-path cost.** Batty gives each workspace its own browser; Pivot has no browser tool, so this does not apply yet.
- **External Executors.** `Assignment.workDir` already exists in the plugin SDK. A Claude Code or Codex Executor would take whichever directory it is given; the choice must not assume the Built-in Executor.

## Added after reading Dori and Ultimate

- **Results beyond one Ticket.** Do Ticket results (reports, drafts, research) need a place that outlives the Ticket's work directory? Dori has `runs/` and `research/` for this. If yes, is it the workspace or a separate folder?
- **Worktrees for a shared project.** If a Ticket works in a git repository, give it a worktree (Ultimate: `<home>/worktrees/<conversationId>`, with a configurable `add` and `remove`). Requires a repository with a first commit; say what happens otherwise.
- **Cleanup rule.** Remove a Ticket's worktree when the Ticket ends and its result is read back (Dori's rule for merged PRs), and say what survives a Resume.
- **Agent configuration in the folder.** Should an Executor read instructions and skills from the folder it works in (Ultimate's `.ultimate/`)? Only after the operator names that folder (see the skills issue's trust decision).

## Naming (decided in this issue's discussion, before the other questions)

Use **workspace** for this folder and **work directory** for the per-Ticket one; see the spec's Name section. If the answer to the main question is "no workspace", close the naming with it and do not touch the glossary.

## Acceptance for closing

A decision per question. If a workspace is added: where it is created, whether the glossary gets a Workspace entry, its mode, what the environment layer tells Executors, a test that a Resumed Ticket sees its files, and a test (or a written risk) for two Tickets touching the workspace at once.

## Answer

Yes to the folder, no to the term. `agent/` is the Executors' folder: Ticket folders at `agent/tickets/<id>`, the rest of `agent/` free for the agent and trusted as a read source. There is no Workspace concept and no glossary entry (R4-3), and no reserved-names rule (R4-4). Not option 4 (one shared cwd). Still open and carried into implementation: retention of Ticket folders, and the cross-Thread exposure, which is accepted as a risk. Record: `.scratch/layout/decisions.md`.
