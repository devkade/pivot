# The Executor runs large work as a DAG of Subagents

Status: needs-triage
Type: research

**From:** [spec](../spec.md), lesson 4 and scenario D. The owner (2026-11-18) wants large requests split as a DAG, and
agreed that the split happens inside one Ticket, in its Executor Session, rather than as Tickets that depend on each
other ([06](06-dag-of-tickets.md), deferred).

**Why inside the Ticket:** prod had 15 completed Tickets on 2026-11-18 (`npm run status -w @pivot/host`), each a short
one-shot request (check a dev instance, summarise a link, change a setting); none waited on another and none was open.
Inside one Executor the DAG adds no Ticket-level state (no edges between Tickets, no new waiting in the start phase),
keeps the whole context in one session, and keeps the person's view to one Thread.

**Gap found:** the extension API already declares subagents (`AgentAPI.subagents`, `SubagentSpec` in
`packages/extension-api/src/agent-api.ts`: one level deep, executor scope only, a tool list and a `maxTurns` count; the
agent contract test checks that shape), but neither the core nor the host runs one, and no entry declares one. Whether
the Built-in Executor gets them is the open issue `.scratch/builtin-executor/issues/05-decide-subagents.md` (structure
P8), which names Pots' children as the reference: each child its own Durable conversation owned by an anchor task, a
reporter task that delivers its answer exactly once across restarts, a stopped child reporting nothing more, a cap on
how many work at once. That issue is this one's prerequisite; this one adds the DAG rules on top.

An Executor that runs an outside coding agent (`.scratch/executor-mux`, structure P6) would bring that agent's own
subagents and needs no core change, but it is not built either.

## Prior art read (2026-11-18)

- **omp-ulw `mass-ulw`** (`~/.omp/agent/extensions/omp-ulw/skills/mass-ulw/SKILL.md`, `references/planning.md`). A
  skill, not a runtime: the lead keeps `doc/mass-ulw/<run-id>/graph.json` (nodes with `id`, `task`, `solutionSpace`,
  `dependsOn`, `status`, `attempt`, `handle`, `artifact`, `verdict`) and an append-only `ledger.jsonl`. Rules worth
  keeping:
  - Before dispatch, reject duplicate ids, missing dependencies, cycles, overlapping write scopes and missing
    verification coverage. Shared writes get an ordering edge or a single owner.
  - `dependsOn` orders work only and carries no context. A producer names the exact output file, its consumer names the
    same file and fails when it is missing. Each node's brief must stand alone.
  - A node is ready only when every upstream node is *verified* complete; a worker returning is not completion.
  - A failed node gets one replacement (two attempts). A blocked node holds only its descendants; unrelated branches
    keep going. Changing a node's definition invalidates it and its transitive dependents, not the graph.
  - Recovery reads graph and ledger first, reconciles live handles, and never starts a second copy of a live node.
  - A final verification stage gates the whole graph; every node completing is not graph success.
- **oh-my-openagent (omo) `ulw-plan` / `start-work`** (bun cache, `dist/skills/`). The plan is a Markdown file in waves
  (5-8 todos per wave), each todo with references, acceptance, QA scenarios and a commit line, plus a dependency
  matrix. The executor ("you do not write code") dispatches every todo of a wave whose dependencies are met at once,
  verifies each by someone other than its implementer, and ends with a final verification wave (plan compliance, code
  quality, manual QA, scope fidelity) that all must approve, then waits for the person's explicit okay. Its task
  schema (`features/claude-tasks/types.d.ts`) carries `blocks`/`blockedBy`.
- **omp's native `agent()`/`wait()`** (`xd://eval/agents`): handles as nodes, an upstream result or handle placed in the
  downstream prompt as the edge, `wait` as the wave barrier, `raise_errors=False` to keep a failure in its own subtree.

## Rules to carry into the Executor (from mass-ulw)

- Validate the graph before starting nodes: unique ids, known dependencies, no cycle, no two nodes writing the same
  files at once (give them an ordering edge).
- An edge orders work only. A node's brief stands alone and names the exact files it reads from its upstream nodes; a
  missing file fails that node.
- A node counts as done only after its output is checked, not when the Subagent returns.
- One replacement per failed node; a failed node holds only its descendants.
- A final check node tests the whole Ticket's goal; then `report` ready with the evidence (ties to 01 and 02).

## Questions

- What does the Subagent tool look like, and does it inherit the filtered shell environment and work directory?
- Is the DAG state kept in the Ticket's work directory (`~/.pivot/agent/tickets/<id>/`) so a restarted Assignment can
  read it? Durable Recovery restores the conversation, not Subagents that were running.
- Prompt or skill: does this go into `executor.md` (pinned by hash, appended to only) or into an Executor skill under
  `~/.pivot/agent/.agents/skills/`?
- How does anyone see whether a Subagent is still working? Progress and the Watchdog see only the Executor Session, so
  a stalled Subagent looks like a long step. Lean (owner, 2026-11-18, to settle with the external Executors of the 2nd
  milestone): Pivot does not watch Subagents itself. An external harness (Claude Code, pi-coding-agent) brings its own
  Subagents that Pivot cannot see into, so the contract sits at the Executor boundary for both kinds: the Executor
  watches its Subagents, puts their state in Progress ("waiting on: 2 of 3 Subagents, api-node silent 12 min"), and
  replaces or reports a stalled one under the one-replacement rule.
