# Implementation plan: named agent roles in one Ticket

Status: needs-triage
Type: task

**From:** [builder-review-design.md](builder-review-design.md) (what the structure is),
[dag-review-bench.md](dag-review-bench.md) (what decides whether it ships), and the build order in the design's own
"Build order" table. Written 2026-11-20. This is the plan the code is written against; the design says *what*, this says
*in what order, with which files, and proved by which test*.

**Worktree:** `~/.pi/agent/wt/pivot-agent-roles`, branch `feat/agent-roles`.

## Where this stands before slice 1

Two pieces are already written and verified in the worktree, so the plan starts from them rather than re-doing them:

| Done | File | Proof |
|---|---|---|
| `SubagentSpec` gained optional `prompt` and `model` | `packages/extension-api/src/agent-api.ts` | `npm run typecheck` |
| The role loader: `agents/*.md` → `Role`, with warnings instead of failures | `extensions/agent-subagent/src/roles.ts` | `extensions/agent-subagent/test/roles.test.ts`, 14 tests |

Their acceptance was the design's own: "a subagent file yields name, tools, maxTurns, prompt and model; a spec without the
new fields behaves exactly as today; an empty directory loads nothing and starts nothing." All three hold.

## What the plan must not break

`AGENTS.md` and the design both demand it, and it is the first test of every slice:

- **Off is byte for byte today.** With no agent entry configured, or the entry `enabled: false`, the prompt, the tool
  list and the tool order are exactly the current ones. `packages/host/test/agent-entries.test.ts`'s `BEFORE` constant
  (measured on commit `28a45a8`) is the standard, and it is the precedent to copy.
- **No core change.** Everything lands in an Executor-scoped agent entry plus config. `check:deps` must stay green.
- **A period tool name is never defined outside the core** (B13). The gate *wraps* `report`; it never redefines it.

## Slices

Each slice ends with a runnable check and leaves the tree green. Sizes are ordered so a slice that turns out wrong is
cheap to back out.

### Slice 1: the `delegate` tool, one child, crash-safe

**Files**
- `extensions/agent-subagent/src/delegate.ts` (new): the tool.
- `extensions/agent-subagent/src/index.ts` (new): the entry definition (`provides: ["agent"]`, `scope: "executor"`), the
  role directory from settings, and the prompt section listing the roles.
- `extensions/agent-subagent/src/settings.ts` (new): `subagentsDir` (default: `<agentDir>/agents`), `maxTurns` ceiling.
- `extensions/agent-subagent/test/delegate.test.ts` (new).

**Design points that must hold, each with the reason**
- `replay: "safe"`, and the child is found by `tx.scanConversations({ ownerTaskId: api.taskId })` inside
  `api.commit()` before creating one. A crash mid-call must reuse the same child, not spawn a second (`README.md:728-735`).
- The child is configured from the role: `tools: [...]` **exactly**, `instructions: role.prompt`, `model` when the role
  names one, `maxTurns` from the role.
- Two removals on every child: `pivot.core.executor` (`CORE_EXTENSION_NAMES.executor`) and the subagent entry's own
  Durable extension, `` `${packageName}__${entryId}__agent` ``. The first stops a child ever calling `report`; the second
  stops nesting.
- An unknown role is a tool error naming the roles that exist. No silent fallback to the parent's settings.
- Empty `agents/`: the tool is present and reports that no roles are configured. `delegate` then does nothing, which is
  the state the bench calls B0.

**Acceptance**
- A kill test: the harness kills the tool mid-call, the rerun returns the same child conversation id, and the child ran
  once (a file the child appends to holds one line).
- A child that calls `report` gets "Tool report is not available".
- A child's `tools` list is exactly the role's, and `delegate` is not among them.
- An unknown role names the available ones.
- With `subagentsDir` pointing at an empty directory, `delegate` returns the "no roles" message and creates no conversation.

**Risk that would send this slice back to the design:** if a task-owned conversation cannot be found by
`scanConversations` after a restart in this harness version, the crash-safe claim is false and the design's step 5
(return the child's text) needs a different idempotency key.

### Slice 2: `verdict` and its refusal

**Files**
- `extensions/agent-subagent/src/verdict.ts` (new): the `verdict` tool.
- `extensions/agent-subagent/src/ledger.ts` (new): `ReviewLedgerDoc`, the session-scoped family keyed by `ticketId`
  (`AssignmentCountDoc` in `packages/core/src/docs.ts:236` is the shape to copy), plus its reader.
- `extensions/agent-subagent/test/verdict.test.ts` (new).

**Design points**
- `verdict({ verdict: "pass" | "fail", findings: [{ file, line?, claim, evidence }] })`. `file` optional, because a
  whole-Ticket verdict has no single file — the design's earlier schema required it and was wrong.
- The tool refuses unless the calling conversation is a child **this tool created for a role whose `tools` include
  `verdict`**, decided from `api.conversationId` against the recorded child ids.
- A verdict is written to the ledger in the same commit as the child's tool call, so a crash cannot leave a verdict
  counted and unrecorded.

**Acceptance**
- A parent's `verdict` call is refused with a message naming who may deliver one.
- A child outside a verdict role is refused.
- A verdict lands in the ledger under the Ticket id, readable from another task.
- A second verdict from the same child replaces the first for that round and does not double-count.

### Slice 3: the `report` wrap and the round budget

**Files**
- `extensions/agent-subagent/src/gate.ts` (new): the wrap, made with `wrapTool(reportTool, …)`.
- `extensions/agent-subagent/src/index.ts`: declare `wraps: [gate(...)]`.
- `extensions/agent-subagent/src/prompts/gate-refused.md` (new): the refusal text, pinned by hash.
- `extensions/agent-subagent/test/gate.test.ts` (new).

**Design points**
- The wrap keeps the name `report` (a wrapper that renames drops its target, `harness/agent.js:212-217`).
- It reads the ledger through `ToolExecutionApi`'s `DocumentReader` (`harness/types.d.ts:183-215`) inside `execute()`.
- Gate rules, in order: `progress`/`idle`/`note` pass; `ready` with no review yet is refused when a reviewer role is
  configured; `ready` after `fail` with `rounds < K` is refused with the findings; `ready` after `fail` with
  `rounds >= K` is refused and names the `blocked` path; `blocked` and `failed` are refused under the same `fail`/round
  condition, so the gate cannot be escaped by reporting blocked at turn one; `dropped` always passes.
- `K` is a count in the entry's settings, default 3, with its default in the schema description.

**Acceptance**
- With the entry off: `report` results are byte for byte today's (the `BEFORE` standard).
- `ready` after a `fail` verdict is refused, and the refusal contains the finding text.
- Round `K+1` is refused and names `blocked`; a session that keeps trying cannot reach `completed`.
- `blocked` at turn one, before any review, is accepted (nothing was claimed).
- `blocked` after `fail` with rounds left is refused.
- The refusal text's sha256 is pinned in the same commit.

**Note the ordering risk:** this slice makes `report` behave differently for the first time. If the wrap cannot read a
committed document inside `execute()` in this harness version, the whole gate design is wrong and must return to the
design doc — that is the one place this plan would stop rather than adapt.

### Slice 4: `agents/reviewer.md` and the wiring a person sees

**Files**
- `extensions/agent-subagent/src/roles/reviewer.md` (new): the shipped default role, `tools: [read, bash, verdict]`.
- `packages/host/src/config.ts` + `agent-entries.ts`: register the entry and its default settings, alongside
  `DEFAULT_AGENT_ENTRIES`'s existing rows.
- `docs/environments.md`: the new tunables (`subagentsDir`, `review.rounds`).
- `packages/host/test/agent-entries.test.ts`: the off state still byte for byte.

**Acceptance**
- An installation with the entry absent behaves exactly as today, and the `BEFORE` constant is unchanged.
- An installation with the entry present and a reviewer role gets the role in `delegate`'s description.
- `check:changed` passes.

## Slice 1–4 boundary: what is deliberately not here

- The `dag` entry (`graph` tool, `.pivot/graph.json`, the pre-dispatch audit, node `verify`, replacement). It is the
  design's step 5 and its own plan, because the bench's R-against-D comparison needs it but nothing before that does.
- The bench of [dag-review-bench.md](dag-review-bench.md). It runs after slice 4 and the DAG entry exist.
- The `builtin-executor.ts`-behind-an-entry move. `structure/08` owns it.

## How this plan is checked

- `npm run typecheck` and `npm run check:changed` after each slice.
- Each slice's own tests, plus the suites its change reaches (`scripts/affected.ts --list` names them).
- The `BEFORE` off-state test after slices 3 and 4, not only at the end: the gate is the change most likely to move
  today's behaviour by accident.
- No e2e during slices; one `npm run check` before a merge.

## Open questions this plan does not settle

These came out of the design and a person decides them. None blocks slice 1.

- `K` = 3 flat, or 2 for a short Ticket? The plan builds 3 as the default and leaves it a settings value.
- On an exhausted budget: `blocked` (this plan) or `ready` with the divergence named?
- `subagentsDir`: `<agentDir>/agents` (this plan) or beside `skillsDir`?

## What a reader should do next

Slice 1. It is the only slice whose risk is in the harness rather than in our code, so it is the one to prove first;
if its crash-reuse acceptance fails, the rest of the design's idempotency story changes and slices 2–3 would be written
against a false premise.
