# Named agent roles inside one Ticket: a coordinator, a DAG of workers, and a reviewer

Status: needs-triage
Type: design

**From:** [spec](spec.md) lessons 2 and 4, [issues/02](issues/02-repeated-failure-limit.md),
[issues/04](issues/04-executor-runs-a-subagent-dag.md), and the prerequisite
[builtin-executor/05](../builtin-executor/issues/05-decide-subagents.md). Written 2026-11-20 after reading pi-durable's
subagent contract, Pivot's current report path, and Ultimate's `agents/` shape (`.re0/research/ultimate.md`).

**Shape, in one sentence.** The Executor Session is the coordinator; roles (`worker`, `reviewer`, `scout`, …) are
frontmatter Markdown files in `agents/`; one `delegate` tool runs any of them; the DAG and the verdict gate are
capabilities a coordinator may have turned on. Two entries, one contract widening, no core change.

## Why

An Executor Session checks its own work and reports Ready, and the core ends the Ticket Completed without judging
(GLOSSARY: Ready). The only gate is prose the same session wrote about work it just did: nothing independent ever looks
at it. The owner's question is how much of the false-completion rate that costs, and whether a reviewer plus a DAG of
worker subagents pays for itself.

The second question — *who else might a Ticket need* — is answered by making the role a file rather than a feature. A
Ticket that needs a scout, a designer or a research lane gets one by adding `agents/<name>.md`, with no entry, no
package and no change to this design.

## The mechanism already exists, unwired

The contract was declared and never given a runtime. Both halves are in the tree:

- **Pivot's side:** `AgentAPI.subagents` and `SubagentSpec { name, description, tools, maxTurns }`
  (`packages/extension-api/src/agent-api.ts:4-24`): one level deep, `scope: "executor"` only. The agent contract test
  asserts the shape and nothing else (`testing/agent-contract.ts:109-120`). Nothing in `packages/core/src` or
  `packages/host/src` reads it: `rg subagents` finds the type, its contract case, and nothing that runs one.
- **pi-durable's side:** the whole runtime. `README.md:716-760` and examples 21/22 give it exactly: a tool creates the
  child inside `api.commit()` with `ownership: { kind: "task", taskId: api.taskId }`, drives it through
  `api.conversation(id)`, and gets these guarantees for free:
  - the child aborts when its call aborts or fails;
  - the parent is idle only once the child is;
  - a `replay: "safe"` tool that reruns after a crash finds the same child through
    `tx.scanConversations({ ownerTaskId: api.taskId })` instead of spawning a second one;
  - a task-owned conversation *starts as a copy of its owner's agent* (`README.md:402`), so the child inherits the
    model, extensions, tools and cwd, and `configure(tx, id, change)` narrows them.

So this is not new machinery. It is one tool that creates a child and a `configure` call that gives the child a role.

## The hazard this design exists to contain

A child that inherits its parent's agent also inherits **`pivot.core.executor`**, which carries `report` and `progress`
(`packages/core/src/tools.ts:399`). An unmodified subagent can call `report({state: "ready"})` and end the Ticket that
its parent is still working on. It also inherits whatever spawns children, so an unfiltered child can recurse.

**Subagents are data, not entries.** (Terminology: GLOSSARY's **Subagent** is the word. "Role" was used in earlier drafts of
this file and is retired — it named the same fields as `SubagentSpec` and a second term for one thing is how two records
start to drift.) An earlier draft of this document hardcoded a `reviewer` entry with its own tools and
model, which is narrower than the contract already in the tree: `SubagentSpec`
(`agent-api.ts:4-11`) carries `name`, `description`, `tools` and `maxTurns`, so a subagent is already a *declaration*.
Ultimate settles the shape — its `agents/*.md` are frontmatter Markdown holding `name`, `resident`, `family` and a
`tools` list, with worker, reviewer, watcher, scout and designer as siblings
(`.re0/research/ultimate.md`, sections 1 and 2) — and Pivot already parses exactly this format for skills without a YAML
dependency (`parseSkillFile`, `extensions/agent-skills/src/skills.ts:43-66`).

So the design becomes:

```
agents/reviewer.md     ---
                       name: reviewer
                       description: Judges a claim against its acceptance criteria.
                       tools: [read, bash, verdict]
                       maxTurns: 20
                       model: opencodex/anthropic2/claude-sonnet-5-5   # optional
                       ---
                       <the reviewer's prompt: what to check, what a finding must carry>
agents/scout.md        <another role, added later, with no code change>
```

### The two fields the contract is missing

`SubagentSpec` cannot express a role today, because it has no `prompt` and no `model`:

| Field | Why it is required | Consequence of leaving it out |
|---|---|---|
| `prompt` | a role's *whole content* is what to check and what to report | every role shares the parent's prompt, so "reviewer" is only a tool list |
| `model` | `.re0`'s metrics design, M2: "검증자가 같은 모델이면 같은 오류를 공유한다" | a reviewer on the builder's model shares its blind spot, and the bench's always-pass control cannot be installed |

Both are **additive and optional**, so the extension-API change is a widening: an existing `SubagentSpec` without them
means "the parent's prompt and model", which is today's behaviour, byte for byte.

### One tool, not two

With roles as data, `review(...)` is not a separate tool: it is `delegate({ role: "reviewer", ... })`, and the
`reviewer` role is the one whose `tools` list includes `verdict`. The gate hooks the role, not a tool name.

`delegate({ role, task, acceptance?, changed? })`:

1. looks the role up in the loaded registry. **An unknown role is a tool error naming the roles that do exist**, not a
   silent fallback to the parent's settings: a coordinator that mistypes `reviewr` must not get a builder in disguise;
2. creates a task-owned child, which inherits the parent's agent;
3. `configure`s it from the role: `tools: [...]` exactly, `instructions: <role prompt>`, `model` when the role names one,
   `maxTurns` from the role;
4. removes what no role may keep — `pivot.core.executor` (so a child can never `report`) and the subagent entry itself
   (so no child can nest, one level, as P8 says);
5. waits for the child, and returns its text plus whether it called `verdict`.

With an empty `agents/` there is no role to name, so `delegate` is present but has nothing to call: a coordinator then
behaves as today, which is the state B0 measures.

### Is `builder` a subagent too? Not a required one

The obvious symmetry — coordinator, builder, reviewer — is wrong for Pivot, and the reason is in Ultimate's own rule
(`.re0/research/ultimate.md`, §2): "실행과 정찰은 위임하되 판단은 위임하지 않는다", with delegation allowed only when the work is
*limited, independent, verifiable, and pays*. All four rarely hold for a Pivot Ticket. Issue 04 measured the shape of real
work here: fifteen completed Tickets, "each a short one-shot request (check a dev instance, summarise a link, change a
setting); none waited on another". For that shape, delegating the build to a child costs a conversation and a context
hand-off to save nothing.

So `builder` is **a subagent that may exist, not one that must**:

| State | Who writes | What the reviewer adds |
|---|---|---|
| today | the coordinator | nothing — it judges itself |
| reviewer on, no `builder` role | the coordinator | the claim is judged by a session that did not write it |
| `agents/builder.md` present and the four conditions hold | a child | the claim is judged, and the judgement is not made in a context already full of the build |

The middle row is why separation exists at all: the moment a reviewer judges, "different session" is already true, and a
`builder` role adds nothing to that. What a `builder` role adds is **context relief** — a coordinator that would otherwise
accumulate every file it read while building. That is a real cost, and it is exactly what a DAG provides per node, which
is why the DAG does not need a `builder` role declared either: a node's child is the builder, because the node *is* the
delegation unit.

The coordinator's prompt therefore carries Ultimate's four conditions as a test, not "always delegate":

- is the work limited enough to state in one assignment?
- is it independent of what the coordinator still holds?
- can its output be verified by a command rather than by reading prose?
- does delegating save more than the hand-off costs?

When all four hold, `delegate`; otherwise build it directly. This is prompt wording, so it is pinned by hash like the rest
of the Executor prompt.

### The parent can see `verdict`; the tool refuses

`verdict` and the `report` wrap live in the same entry, so the parent session can see `verdict` too, and a prompt rule
would not stop it. The tool refuses instead: a `verdict` call fails unless the calling conversation is a child this tool
created for a role whose `tools` include `verdict`. It can tell, because `ToolExecutionApi.conversationId` is available
(`harness/types.d.ts:190`) and the created child ids are recorded with the role that made them. Only a child writes a
verdict.

### Entries: two, and the gate lives with the reviewer

| Entry | Package | Provides | Default |
|---|---|---|---|
| `subagent` | `@pivot/subagent` | `delegate`, the role loader (`agents/*.md`), the role registry, **and the `report` wrap with its verdict ledger** | off |
| `dag` | `@pivot/dag` | the `graph` tool and the DAG prompt section | off |

**The wrap belongs to `subagent`, not to `dag`.** An earlier draft put it in `dag`, which gets the dependency backwards:
the gate judges a *claim*, and a claim exists whether or not a DAG produced it. With the wrap in `dag`, "reviewer only,
no DAG" could not be reviewed at all — and that is the owner's first comparison. So the gate ships with the capability
that makes claims judgeable, and the DAG is only decomposition.

The cost of this placement is stated plainly: `subagent` off means "no children **and** no gate", so the bench's
baseline run (B0) is the only run without a wrap. That is correct, because a `ready` from a single-context session is
exactly what the gate exists to weigh.

### The ledger and the three gates

The ledger is a **session-scoped document family keyed by `ticketId`**, not a task-scoped doc. This is forced, and
Pivot already has the pattern: a task-scoped document is addressed by the *calling* task's id, so a verdict written by a
child's tool would land where its parent cannot read it. `AssignmentCountDoc` is the confirmed precedent
(`docs.ts:236-242`, read as `tx.doc(AssignmentCountDoc, ticketId, null)` from `deliver.ts` and `retry.ts`), and a
session-scoped member is addressable from any task.

```
ReviewLedgerDoc = defineDocFamily<{ assignment: number; rounds: number; lastVerdict: "pass" | "fail" | null; findings: Finding[] }>({
  kind: "pivot.review-ledger", version: 1, scope: "session", family: true, initial: () => ({...}),
})
```

The `assignment` field inside the value is what makes rounds per-Assignment: a Resume starts a new Assignment, and the
reader resets `rounds` when the recorded assignment differs from the current one. So a fix loop gets its full budget
again after a person resumes the Ticket, and a retry does too.

Three things read it.

1. **`report` is wrapped, not rewritten.** The reviewing entry declares `wraps: [wrapTool(reportTool, ...)]`. Confirmed
   mechanics, not assumed:
   - the wrap resolves **by tool name** at each request, against whichever tool won the name
     (`harness/agent.js:212-217`), so wrapping the core's `report` needs no reference to the core's tool object;
   - it applies only where the wrapping extension is selected, which is the Executor's agent, so Main is untouched;
   - a wrapper that **renames** drops its target, so the wrapper keeps the name `report`;
   - `ToolExecutionApi` extends `DocumentReader` and carries `commit` (`harness/types.d.ts:183-215`), so the wrapper reads
     the ledger inside `execute()` and decides on committed state.

   The core's `report.ts` stays untouched and the core still judges nothing; the rule lives in the extension.
   - `ready` while `lastVerdict === "fail"` and `rounds < K` is refused with the findings in the refusal, so the session
     fixes them and calls `review` again rather than reporting.
   - `ready` while `lastVerdict === "fail"` and `rounds >= K` is refused too, and the refusal says to report `blocked`
     naming the findings. After the round budget a person decides; the session does not get to end it as done.
   - `ready` with no review at all is refused when review is on for the Executor, with one line saying to call `review`.
   - **`blocked` and `failed` are gated too**, and this is the hole that would otherwise undo the whole design. Without
     it a session escapes the gate by reporting `blocked` at turn one, which ends the Assignment and moves the decision
     to a person who has no verdict to read. The rule: `blocked` and `failed` are refused when `lastVerdict === "fail"`
     and `rounds < K` (fix it first), and are accepted when no review was ever asked for *and* the report's text names
     why the work could not proceed. `dropped` is not gated: dropping is the person's decision relayed, not the
     session's claim of completion.
   - `progress`, `idle` and `note` are never gated.
2. **The round counter is structural.** `K` is counted from the ledger, not from the prompt: a session cannot argue its
   way past it. `executors.builtin.review.rounds`, default 3 (Untangle's number), a count with its default in the schema
   description and a row in `docs/environments.md`.
3. **Evidence keeps its existing shape.** `report.evidence` is already free text the core stores and never judges
   (`extension-api/src/report.ts:19-20`), and `Evidence`/`checkEvidence()` already exist and already refuse a claim
   nobody could act on (`extension-api/src/executor.ts:97-111`). They are wired to `ClaimStore.put` only, which is the
   multiplexer's path. The review gate adds a *reviewer's* verdict; it does not add a second evidence format.

`ready` ending the Ticket as Completed is unchanged. What changes is that the session reaches it through a verdict.

## Placement verdicts (scopechk, 2026-11-20)

Read against Pivot's own sources. Two of the three questions were already answered by the tree, which changes what is
left to decide.

| Item | Verdict | Criterion and where it is written |
|---|---|---|
| Subagent capability (`delegate`, `review`, and the DAG on top) | **In scope, home already named** | `structure/08`'s placement table lists `executor-subagents`: "new; `subagents` declared on the profile", scope executor. `ATTACH_POINTS` includes `agent` (`attach-points.ts:10`). |
| An agent role as an extension kind | **In scope, already built** | `AgentAPI { kind: "agent"; scope: main \| executor \| both; durable }` (`agent-api.ts:15-24`); `defineAgentFacet` (`chord.ts`); `compose.ts:181-188` registers an entry's `agent` capability as `<entry>__agent`. Note it is an **attach point**, not a `PivotExtension` kind: `KINDS` is `surface \| executor \| watchdog` (`extension.ts:68`). |
| The Executor as an Executor extension | **In scope after one change** | `kind: "executor"` and the `executor` attach point exist (`extension.ts:51`, `attach-points.ts:10`), but the built-in one says of itself "It is an ExecutorExtension without being an extension: nothing loads it" (`builtin-executor.ts:17-18`). `structure/08`'s remaining list already carries `extensions/executor-builtin`, waiting on issue 07. |

The change for the third: move `builtin-executor.ts` behind the entry the table already reserves, so the built-in
Executor composes through the same path as any other. That belongs to `structure/08`'s remaining list, not here, and
nothing in this design or its bench depends on it.

Nothing was moved. Two things are settled by the above and should not be re-litigated: **an agent is an `agent`
capability attached to an entry, and the Executor is an `executor` capability on an entry** — both already in the
contract.

## Where the DAG state lives

The question "where does `graph.json` go" turns out to be load-bearing, not clerical: the write tools are confined to
the session's `cwd`, and a child inherits the parent's `cwd`.

**Measured, not assumed.** `confinedToWorkDir` (`extensions/coding-tools/src/index.ts:70-84`) refuses an absolute path
and anything normalizing outside the cwd, and `toolFor` applies it to **`write` and `edit` only**. Run against the real
predicate:

| path | `write` / `edit` | `read` | `bash` |
|---|---|---|---|
| `.pivot/graph.json` | allowed | allowed | allowed |
| `graph.json` (flat) | allowed | allowed | allowed |
| `nodes/schema/diff.patch` | allowed | allowed | allowed |
| `../.pivot/graph.json` | **refused** | allowed | allowed |
| `/Users/.../tickets/other/x` | **refused** | allowed | allowed |

The source says why, in its own comment: *"Writes are confined, reads are not: an absolute path in `write`/`edit` is what
put a file in the work root instead of the Ticket's directory, while reading outside it corrupts nothing and a person may
name any file they can reach."*

Two consequences, and the second corrects an error in an earlier draft of this document:

1. `bash` is not confined at all (`index.ts:114-124` builds it without the wrap), so a shell command can write anywhere.
   Confinement is a guard on the write tools, not a sandbox.
2. **`read` accepts absolute paths.** So a handoff may be absolute, exactly as `planning.md` demands: a producer writes
   `nodes/api/out.json` relative to its own cwd, and a consumer reads it by the absolute path its assignment names. An
   earlier draft claimed Pivot had to diverge to relative handoff paths; that was wrong, and no divergence is needed.

That yields three candidates and one recommendation.

| Where | Why not, or why |
|---|---|
| **`<workDir>/.pivot/graph.json`** | **Recommended.** Inside the Ticket's one work directory (`executor-context.ts:146`), so a restart and a Recovery re-walk find it. The dot-directory keeps bookkeeping out of the Ticket's own output namespace: a brief that says "create one JSON file here" cannot collide with the graph, and `ls` in the work directory shows only work. Measured: `.pivot/graph.json` and `.pivot/nodes/api/out.json` pass the write predicate, and `../.pivot/graph.json` is refused. |
| `<workDir>/graph.json`, flat beside the work | Workable but worse: it shares the namespace with deliverables. Measured collision: with both present, `ls *.json` lists `graph.json` even though `ls` alone hides the dot-directory, so any brief or verifier that globs JSON files picks up Pivot's bookkeeping. `claim.json` sits here today only because it shipped before this choice existed. |
| Outside the work directory, keyed by `ticketId` under the state dir | Rejected. It is outside every session's cwd, so the parent cannot reach it with `write` either — the parent would need a core-side writer, which is the core change this design exists to avoid. |

**`claim.json` stays where it is.** It is an already-shipped contract (`claim-store.ts:5-10`, `ExecutorContext.claim`),
and moving it would change a path external Executors are told about for no gain. So a Ticket's dot-area and its flat
area each hold one Pivot-owned file, which is a small inconsistency to accept rather than a migration to perform. A
later cleanup can align them; this design does not do it.

**One thing the dot-directory does not fix.** `readdirSync` still lists it — only shell globs skip a leading dot.
Measured: a directory holding `.pivot/` and `work.txt` gives `readdirSync → ['.pivot', 'work.txt']`. Any verifier that
counts entries in the work directory must filter names starting with `.`; the codemode `sweep` verifier
(`packages/e2e/eval/codemode/tickets.ts:83`) counts `readdirSync` results and is the precedent to copy with that filter
added.

The child can still clobber the parent's graph: it shares the cwd and holds `write`. Three states, pick one and write it
down:

1. **Accept it.** The ledger is the parent's again at the next verify, and a clobbered graph shows up as a failed
   `verify` on a node already marked `verified`. Cheapest, and the bench will show whether it happens.
2. **Give the child a subdirectory** `nodes/<id>/` as its cwd via `configure({ cwd })`, so the graph file is one level
   up and `../` refuses it. Withdrawn, and the reason is not the one first written here: `read` takes absolute paths
   (measured above), so a consumer could still read a sibling's output. The problem is the **producer** side — a child
   whose cwd is `nodes/schema/` cannot write to `nodes/api/` at all, because `write` refuses `../`. Every node would be
   sealed into its own directory and the shared files a DAG exists to pass along become unwritable.
3. **Add `graph` to the parent's tool surface only** and keep it out of the child's `tools:` list. This is the honest
   fix: the parent writes the graph through a small tool rather than `write`, and a tool name the child does not have
   cannot be called. One more tool in the entry; no path trickery.

Recommendation: 3, writing to `<workDir>/.pivot/graph.json`, because it also gives the parent a place to validate the
graph (duplicate ids, cycles, parallel write conflicts) before dispatch, which `planning.md` demands anyway. 1 remains a legitimate fallback if 3 costs more than the
bench justifies.

**No divergence from mass-ulw's handoff rule is needed.** Producers and consumers can both "name the exact absolute
output file" and "the same literal input path", because the asymmetry in Pivot's tools supports it: a child writes
`nodes/api/out.json` relative to its cwd (`write` refuses absolute paths, which is what keeps a write inside the Ticket),
and a consumer reads the absolute path its assignment names (`read` accepts absolute paths). The rule to write into a
node's assignment is therefore: **produce with a relative path, consume with the absolute one.**

Note also what option 3 does *not* buy: a child with `bash` can still rewrite `graph.json`. That is why the parent
re-reads and re-audits the graph after every wave rather than trusting the file it wrote.

## Then the DAG, on the same primitive

Only after the two tools above hold. Issue 04's rules stay as written, and the subagent gives each node a clean context:

- The parent writes nodes `{ id, task, dependsOn, writes, verify }` into `graph.json` in the Ticket's work directory, not
  into the conversation, so a restarted Assignment reads it back (issue 04's open question). A **planner child** may
  propose that array — it is a good use of a fresh context — but it *returns* the proposal and the parent commits it. The
  file has exactly one writer, which is what keeps `planning.md`'s "never create concurrent writers" true.
- A node is `delegate`d with a brief that stands alone; it is done when its `verify` command passes, not when the child
  returns (mass-ulw's rule).
- Two nodes naming the same file get an ordering edge. `writes` is declared, so the check is textual and cheap.
- The final node is a `review` of the whole brief, not of one node.

The DAG changes how work is split. It does not change how completion is decided: the same verdict gate closes it.

## Build order

The shape is one entry per capability, all off by default, so the bench flips existing machinery rather than needing new
config. **Both layers are built before the bench runs**: a bench cannot A/B a DAG that does not exist, so "build the
DAG only if the bench says so" would be circular and is not this plan.

Each step is checkable on its own, and each one leaves the off path byte for byte unchanged while the entry is off
(AGENTS.md).

| Step | What lands | How it is checked |
|---|---|---|
| 1 | the subagent loader (`agents/*.md`, parsing with `parseSkillFile`'s dependency-free frontmatter reader) and `SubagentSpec` widened with optional `prompt` and `model`. **No role is required**: an empty `agents/` is a valid installation | a subagent file yields name, tools, maxTurns, prompt and model; a spec without the new fields behaves exactly as today; an empty directory loads nothing and starts nothing |
| 2 | `delegate` in the `subagent` entry: one child, `replay: "safe"`, child found through `scanConversations({ ownerTaskId })`, `configure` from the role | a test where the harness kills the tool mid-call and the rerun reuses the same child id; a test that a child calling `report` is refused because the tool is not in its set |
| 3 | `agents/reviewer.md`, `verdict`, and the refusal that keeps `verdict` to children | a scripted reviewer returning `fail` and one returning `pass`; a parent's `verdict` call refused; `write` absent from the reviewer's tool list |
| 4 | `ReviewLedgerDoc` and the `report` wrap in the `subagent` entry, plus the round budget and the `blocked` escalation | with the entry off, the same `report` results as today and Main's bundle unchanged; round `K+1` refused; a session that keeps trying cannot reach `completed` |
| 5 | the `dag` entry: `graph` tool, `.pivot/graph.json`, the pre-dispatch audit, `verify` gating, one replacement per node, the final verification node | a straight-line graph reproduces B0's verified count; a failed node holds only its descendants; a re-run after a kill finds the same children |
| 6 | the bench of [dag-review-bench.md](dag-review-bench.md) | `--dry` with the honest scripted session passes every verifier; the lazy session verifies 0/N and, with review on, never reaches `completed` |
| 7 | whatever the bench's fixed rules say ships | the R-against-D comparison the rules name |

`docs/environments.md` gets a row per tunable at step 4 (`review.rounds`), and the `report` wrap's refusal text is
model-facing wording, so it is pinned by hash in the same commit (`packages/core/test/prompt-files.test.ts`). A role's
prompt is not pinned by hash: it is the person's file, not the core's wording.

## Cost, stated plainly

Per Ticket with review on: at least one extra conversation, one extra model with its own prompt, and roughly one extra
turn per round. On the codemode measurement shape (~1 100 tokens of prompt per request for a similar tool), a
reviewed short Ticket likely doubles its token cost. That is why the round limit and the off switch matter, and why the
DAG needs a measured case rather than an argument ([dag-review-bench.md](dag-review-bench.md)).

## Not built here

- Nested subagents: one level, as the contract says.
- Peer sessions talking to each other (spec's "Not taken").
- A reviewer that runs the project's own test suite as the acceptance oracle. That is closer to the Completion binding
  seam (`judges.ts`), and it belongs there, not in a subagent.
- Any core change. Everything above sits in Executor-scoped agent entries plus config.
- **The `builtin-executor.ts`-behind-an-entry move.** The placement section names it as a prerequisite for a bench axis
  the bench does not have; that reference is withdrawn. It is a real piece of work (`structure/08` already reserves
  `extensions/executor-builtin` and it waits on issue 07), it is **outside this design**, and the bench of
  [dag-review-bench.md](dag-review-bench.md) does not need it, because all three runs use the built-in Executor
  unchanged.

## Open, for the owner

- `K`: **3 is the working default** (Untangle's number, and the count issue 02 names), with 2 for a short Ticket as
  the alternative. The number is a config value, so this is a default to confirm, not a design fork.
- Does an exhausted round budget report `blocked`, or `ready` with the divergence named? This design says `blocked`.
  The alternative keeps Ready unjudged and puts the decision in the person's hands through the report text.
- Off switch shape: there is no new key. An agent entry is an `extensions` entry that `provides: ["agent"]`
  (`config.ts:257`, `attach-points.ts:10`), so the switch is the one P11 already defines:
  `extensions.<entryId>.enabled: false` composes nothing for it. Off must be byte for byte today, with a test per
  capability (`agent-entries.test.ts`'s `BEFORE` constant is the precedent).
