# Does Pivot need a worktree lease for concurrent dev agents?

Status: needs-triage
Type: research

## Question

Soulstream manages its shared worktrees through one tool (the `worktree-manager` skill: create, list and remove go
through Soulstream's MCP tools, and an agent never switches the base checkout's branch or makes a worktree by hand).
Should Pivot have an equivalent: a lease that says which agent holds a worktree, so a second agent does not build on it,
and so a worktree is removed only when no one holds it?

## Two layers that are easy to mix up

1. **Dev agents building Pivot.** Several agent sessions change this repository at once, each in a worktree under
   `~/.pi/agent/wt/`. On 2026-11-25 the base checkout listed 49 worktrees (`git worktree list`), and its local `main`
   (`5ed050d`) was not an ancestor of `origin/main`
   (`a028d60`), so a lane that branched from local `main` would have built on commits the remote does not have.
   `.ultimate/settings.json` already declares a worktree isolate (its setup runs `npm ci`), so one harness creates
   worktrees; nothing records who holds one or when it can go.
2. **Pivot's own Executors.** Each Ticket runs in its own directory, `agent/tickets/<id>`
   (`docs/environments.md`), made by the builtin Executor (`packages/core/src/builtin-executor.ts`). That isolates the
   cwd, not a repository: two Tickets told to change the same checkout outside their directories would still share it.
   Pivot's source never creates or hands out a git checkout (no `worktree` in `packages/` or `extensions/`), so this is
   a question for when a Ticket is first given a repository to work in.

## Options

- **A. Nothing in Pivot.** Layer 1 is the dev harness's concern (it creates the worktrees, so it can own their life);
  layer 2 waits until a Ticket works in a repository.
- **B. A read-only report.** A script lists worktrees whose branch merged or vanished, and the base checkout's `main`
  when it diverged from `origin/main`. No lease; a person or the harness removes what the report names.
- **C. A lease file.** Creating a worktree writes `<worktree>/.lease` (holder, pid, start); removing or reusing one
  checks it. Needs every agent to go through one command, which is what Soulstream gets from its MCP tool and Pivot does
  not have.
- **D. Per-Ticket worktrees.** When a Ticket's brief names a repository, the Executor makes a worktree inside
  `agent/tickets/<id>` and removes it when the Ticket ends, so Tickets never share a checkout.

## Leaning

A for now, with B as the cheap step if stale worktrees keep costing review rounds. C only pays off with a single entry
point for every agent. D belongs to the Executor design, decided when a Ticket first gets a repository to work in.

## Comments
