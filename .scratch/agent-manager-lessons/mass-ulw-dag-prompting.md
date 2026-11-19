# What mass-ulw actually specifies for a DAG, and what it deliberately leaves out

Status: resolved
Type: research

> **How to read this.** It records what mass-ulw says, not what Pivot will do. `Status: resolved` means the reading is
> finished; every decision stays in [builder-review-design.md](builder-review-design.md), which is `needs-triage`.
> Terms quoted from mass-ulw and not defined here (`requestedTier`, `handle`, `solutionSpace`, "checkpointed phase")
> are mass-ulw's own and are left as quoted rather than translated, so a later reader can check them at the source.

**Read 2026-11-20** from `~/.omp/agent/extensions/omp-ulw/skills/mass-ulw/`: `SKILL.md` (58 lines) and
`references/planning.md`. Quotations below are that skill's own words. This note is the evidence base for the DAG
design in [builder-review-design.md](builder-review-design.md); it is not Pivot's decision.

## The sentence that decides the shape

> This skill adds durable graph state, not a DAG SDK or orchestration API.

and:

> Current native OMP instructions own execution, delegation, roles/models, tools, waiting and verification.

So mass-ulw is **a state contract, not an engine**. It says what must be written down and what must be true before and
after each transition; how a node's work is performed belongs to the host. That division is why it transfers to Pivot
cleanly: `graph.json` is the state contract, and pi-durable's subagent tool is the execution it never specifies.

It also says plainly what it does not provide:

> The inspection surface is the graph, ledger and actual host-provided state; no graph widget, journal replay or
> automatic recovery service is assumed.

So nothing in it may be read as "the runtime does this for you".

## Files, and where they go

> - `doc/mass-ulw/<run-id>/graph.json`: definition and current node state.
> - `doc/mass-ulw/<run-id>/ledger.jsonl`: append-only transitions, evidence, failures and revisions.

Both are **lead-owned**: the orchestrating session writes them, children never do. A run covers one checkpointed phase;
a new phase gets a new run, and:

> changed definitions within a phase invalidate affected nodes and descendants.

## The node record

```text
key, name, phase, status,
nodes: [{
  id, task, solutionSpace, agent?, requestedTier?, resolvedModel?,
  dependsOn, status, attempt, handle?, artifact?, verdict?
}]
```

`planning.md` adds what each node's assignment must carry: "a stable id, a self-contained assignment, `solutionSpace`,
explicit read/write scope, acceptance evidence and `dependsOn`". It keeps `TASK, DELIVERABLE, SCOPE, VERIFY, STOP WHEN`
when the host's brief format has them, and says their load-bearing content for the graph is "the node's output
path/shape, exact owned files, dependency inputs and binary acceptance observable".

`handle` and `resolvedModel` are recorded "only from an observed result" — never predicted.

## Edges carry ordering, never data

This is the rule most likely to be got wrong, so in its own words:

> `dependsOn` orders work only. Producer assignments name exact absolute output files; consumers name those same files
> and fail on missing handoffs. A completed dependency neither transports context nor proves its artifact exists.

> `dependsOn` provides no data substitution. A downstream assignment must be usable without parent conversation or
> implied upstream context.

> A node becomes ready only when all dependencies are **verified** complete.

So a child's return is not an edge, and not evidence. The file plus its verdict is the edge.

## The pre-dispatch audit

> Reject duplicate ids, missing dependencies, cycles, parallel write conflicts and missing evidence/verification
> coverage before dispatch.

> Edges represent consumed outputs or real write ordering; unrelated branches can advance independently.

**This is only half true of mass-ulw's own record, and the gap matters.** Duplicate ids, missing dependencies and
cycles are checkable from `nodes[]` as quoted. **Parallel write conflicts and missing verification coverage are not**:
the record above has no `writes` field and no evidence field. `planning.md` says each node carries "explicit read/write
scope, acceptance evidence and `dependsOn`", so those live in the assignment rather than the graph record. Pivot's
`graph.json` therefore carries `writes` and `verify` **in the node record itself** — a deliberate widening, not a
transcription.

## The handoff contract

`planning.md`'s table, which is the part with real teeth:

| Producer | Consumer |
| --- | --- |
| Exact absolute file path owned by this node | The same literal input path |

Pivot can keep this rule unchanged. Its tools are asymmetric on purpose (`coding-tools/src/index.ts:114-141`):
`write`/`edit` refuse absolute paths so a write cannot escape the Ticket, while `read` accepts them. So a node
**produces** with a relative path from its own cwd and its consumer **reads** the absolute path the assignment names.
The `../` check and the absolute-path check live on the write side only.
| Required report sections and size bound | The facts/sections it consumes |
| Evidence and source references | The check that rejects absent or invalid input |

> Preserve the handoff file and its verdict before releasing its consumers. Missing files or unsupported claims block
> those consumers, not unrelated branches.

And for wide graphs:

> use bounded reports and staged reduction so downstream nodes consume verified digests rather than an unbounded set of
> raw outputs.

This is the answer to the context-growth risk: the reducer writes a bounded digest, "normally at most 5k tokens",
citing its verified handoffs, and downstream reads the digest rather than the pile.

## Evidence form

> VERIFY carries the data behind each factual conclusion: `OBSERVED: <read URL | file:line | command and observed
> result>`.

> Conclusions must trace to a page or file actually read or a tool/command result actually observed; distinguish
> observations from inferences and their limits. Code shape or plausibility alone does not prove runtime behavior.

> DEAD END decisions carry `PROBED: <searches/reads/commands and observed results>`.

The distinction that matters for Pivot: an observation and an inference are different fields, and a node cannot mark
itself complete on the second.

## Completion of the graph

> A final verification stage gates graph completion against the binding criteria; child completion alone is not graph
> success.

> The recorded artifact and verdict must establish the declared deliverable, not merely a successful worker return.

## Recovery

> Read graph and ledger first. Reconcile actual retained handles; never duplicate a live node. Reuse unchanged complete
> outputs only while their evidence remains fresh.

"Fresh" is undefined in the source and is the most load-bearing undefined word in that section. Pivot defines it as a
**digest of the output file recorded beside the verdict**: fresh means the file still hashes to what the verdict was
about, checkable without a clock. A time window would be a duration, and AGENTS.md allows one only for a schedule or a
threshold a person thinks in wall-clock terms.

> A failed/cancelled attempt must settle before replacement. Retain successful siblings; allow one replacement per
> logical node (two total attempts), with the failure context recorded.

"Settle" is undefined in the source. Pivot reads it as: the child conversation is idle or terminal and no longer holds
the work directory, which pi-durable gives directly (`waitForIdle`, and a task-owned conversation's work is done once
the parent's call returns). Starting a replacement before that is the "never create concurrent writers" rule.

> A blocked ancestor holds only its descendants; unrelated branches remain eligible.

> A definition revision invalidates that node and transitive dependents, not the whole graph. Record the revision and
> settle or steer existing work before replacing it; never create concurrent writers.

> On exhausted attempts or an unresolved capability/owner decision, record the exact gap and await explicit
> user-directed recovery.

Two things worth naming as deliberate omissions: there is no automatic retry and no idempotent start —

> state files do not imply automatic retries, idempotent starts or host journal replay.

## What Pivot keeps, and what changes

| mass-ulw | Pivot |
|---|---|
| `doc/mass-ulw/<run-id>/graph.json` | `<workDir>/.pivot/graph.json`. Pivot keeps P7's one work directory per Ticket and puts bookkeeping in a dot-directory inside it, so a brief's own deliverables cannot collide with the graph. mass-ulw's path is per-run because a host may run several; a Pivot Ticket is the run. |
| `ledger.jsonl` append-only | **dropped.** Pivot reads the same facts from Durable's committed state, so an append-only file would be a second, drifting copy. mass-ulw needs a file because its host keeps no state; Pivot already has one. |
| a lead session writes graph and ledger | the **parent Executor Session writes `graph.json`**, through a small `graph` tool rather than `write` (see the design doc's location section). A child receives node definitions only through its own assignment text. A planner *child* may propose node objects, but it returns them and the parent commits them — the file has one writer. |
| execution, delegation, waiting are the host's | `delegate` on a Durable subagent, `Promise.all` for a wave, `waitForTask` where a task-native shape is needed |
| "no graph widget, journal replay or recovery service" | Pivot adds none either: Recovery re-walks the Assignment, and `graph.json` is what it reads |
| one replacement per node, two attempts | a **separate counter** from the reviewer's round budget, which defaults to 3. Attempts bound a node's retries; rounds bound how many times a reviewer may reject the whole Ticket. The first draft claimed they were the same count; that was wrong. |

The one rule Pivot must add that mass-ulw can leave to its host: **a child may not end the Ticket.** mass-ulw has no
`report`; Pivot's Executor does, and a task-owned child inherits it. That is why every child's `configure` removes it.

## Sources

- `~/.omp/agent/extensions/omp-ulw/skills/mass-ulw/SKILL.md`
- `~/.omp/agent/extensions/omp-ulw/skills/mass-ulw/references/planning.md`
