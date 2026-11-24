# One Ticket's coordinator, builder, reviewer and criteria graph

Status: needs-triage
Type: design

**From:** [spec](spec.md) lessons 2 and 4, [issues/02](issues/02-repeated-failure-limit.md),
[issues/04](issues/04-executor-runs-a-subagent-dag.md), and the prerequisite
[builtin-executor/05](../builtin-executor/issues/05-decide-subagents.md). First written 2026-11-20; rewritten as v1 on
2026-11-22 after the owner's design review (grilling rounds and a review pass in the session of 2026-11-19).

**Shape, in one sentence.** The Executor Session is the coordinator; it turns the request into a graph of criteria,
hands nodes to a builder, and is finished only when an independent reviewer's verdict, bound to the current content of
the work directory, says pass. Builder and reviewer are subagents declared as frontmatter Markdown files in `agents/`; the graph check and the verdict gate
are capabilities an entry turns on. No core change.

## Goal and scope

This design is about **the Executor alone**: that it understands the request clearly, carries it out without leaving
any part out, and raises its rate of correct results through review. Whether Main can trust a completion claim is a
separate question, owned by Main together with the Executor, and is out of scope here.

Three aims, one mechanism each:

| Aim | Mechanism | Who holds it |
|---|---|---|
| clear | understanding first: facts are looked up, only decisions are asked, all open questions in one round | prompt |
| nothing left out | every item of the request maps to a node of the criteria graph; the reviewer checks the items against the request | prompt and graph tool audit; reviewer |
| correct | a reviewer judges the result against the criteria and its own risk probes, and the Executor is done only on its pass | **code** (verdict gate) |

Review is a trade-off: it costs a conversation, a model and turns per round, and a reviewer can reject work that was
right. The design tunes the trade-off with reviewer diversity (below) and a round limit, not by making review optional.

## Principles

These were borrowed from three outside method collections the owner works with. Pivot borrows the ideas; it calls
none of those collections, reads none of their files, and copies none of their formats by name.

- **Keep test.** Pivot code holds only what, if missing, would make the Executor leave something out or get it wrong
  in a way a prompt cannot reliably prevent. Today that is one blocking mechanism: a `ready` Report needs a review whose latest verdict is
  not a witnessed failure, on the files as they are. Everything else (the graph, round counts, notes) guides and does
  not block. Measured reason: a dev-set run with more blocking kept correct results flat and blocked correct work 2→6
  (`dev-v1-r`).
  How to understand, how to plan, and how to verify stay in prompts and in the target repository's own instructions.
- **Add test.** A new mechanism enters only when the same failure was recorded twice, or when the bench measures a
  difference. A quality aid that the bench shows changes nothing is removed.
- **Discard test.** Existing code is judged layer by layer: apply the keep test first, and send only the layers where
  it is disputed to an independent cold read. What proved itself (contracts, tests, gates, vocabulary, recorded
  failures) carries forward; the rest moves to an `archive/` branch, never deleted.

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

**Subagents are data, not entries.** (Terminology: GLOSSARY's **Subagent** is the word for a child and its file.
"Coordinator", "builder" and "reviewer" name jobs: the coordinator is the Executor Session itself, and a builder or a
reviewer is a subagent.) A hardcoded `reviewer` entry with its own tools and model would be narrower than the contract
already in the tree: `SubagentSpec`
(`agent-api.ts:9`) carries `name`, `description`, `tools` and `maxTurns`, so a subagent is already a *declaration*.
The shape is a frontmatter Markdown file per role holding a name, a model family and a tools list, with worker,
reviewer, watcher, scout and designer as siblings (prior art: Ultimate's `agents/*.md`, read in
`.re0/research/ultimate.md`, sections 1 and 2), and Pivot already parses exactly this format for skills without a YAML
dependency (`parseSkillFile`, `extensions/agent-skills/src/skills.ts:43-66`).

So the design becomes:

```
agents/reviewer.md     ---
                       name: reviewer
                       description: Judges a claim against its acceptance criteria.
                       tools: [read, bash, verdict]
                       maxTurns: 20
                       model: <provider>/<model-id>   # optional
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

### Jobs: coordinator, builder, reviewer

| Job | Does | Does not |
|---|---|---|
| **coordinator** (the Executor Session) | reads the request, looks up facts, asks the person's decisions in one round, writes the criteria graph, hands nodes to builders, runs the reject loop | build, judge |
| **builder** | takes one node and its criteria, produces the change and its evidence | declare done |
| **reviewer** | starts in a fresh context, judges the result against every criterion, adds its own risk probes, proves each finding by running it | see the builder's transcript or reasoning, write files |

`delegate({ subagent, task })` runs a builder. It refuses any subagent whose tools include `verdict`, and its description
does not list them. `review()` takes no task text: it builds the reviewer's input itself (the request from the
session's `pi.user` entries, which only Pivot writes, the criteria graph, and the work directory) and creates the
reviewer child. The reviewer is the first subagent file whose tools include `verdict`, else a built-in one (`read`,
`bash`, `verdict`, 20 turns), so there is always a reviewer.

### Criteria are shared; independence comes from elsewhere

The builder sees every criterion, including what evidence each one expects. Hiding the definition of done would make
the builder guess at it. The reviewer's independence comes from four things instead:

1. **Fresh context.** The reviewer never receives the builder's transcript, summary or reasoning, only the request, the
   criteria and the files.
2. **Probes derived after the fact.** The reviewer reads the result and derives its own risk probes from it (empty,
   boundary, malformed, concurrent and failure paths where the change can reach them). Builder and reviewer run in
   sequence, so the builder cannot know these probes in advance.
3. **Proof by running.** A defect blocks only with a witness: a command, its output and the requirement or criterion it
   breaks. A suspicion from reading is a note and does not block. A verdict without
   an evidence path is inconclusive, and inconclusive is not a pass.
4. **Model diversity**, as a tunable (next section).

### Reviewer diversity, with or without a second provider

A reviewer helps exactly as much as its errors differ from the builder's. Different model families are one way to get
that, and the most expensive. In order, strongest effect first (an inference, to be measured by the bench):

1. evidence from running something (tests, real calls, scripts): a non-model judge that shares no model's bias;
2. a fresh context with no builder narrative;
3. briefs split by lens (correctness, omission, adversarial input);
4. a different model from the same provider, or a different reasoning level;
5. a different model family.

1 to 3 are always on. 4 and 5 are settings (`reviewerModel`), so a deployment with a single provider still runs the
whole design. A same-family reviewer is allowed; agreement across models is read as coverage, not as proof of
correctness.

### No ledger: the transcript is the record

A file in the work directory cannot hold the verdict: the builder has `bash` there and could write `pass` into it. The
record is the session's transcript. A `review` call's result is a `pi.tool-result` entry the harness writes, carrying
`toolName`; no session can author one. Its first line is `review <pass|fail> <digest>`, where `<digest>` is a sha256 over
every file in the work directory except `.git`, `node_modules` and the files under `.pivot` other than
`.pivot/graph.json`, taken after the reviewer finished.

- **Side effects are avoided, not punished.** The reviewer runs file-writing checks on copies outside the work
  directory; the digest is taken after it finished, so a byproduct never voids a verdict.
- **A reviewer that ends without a `verdict` fails the review.** Silence is not a pass.
- **`verdict` called anywhere else counts for nothing.** Only `review` reads verdicts, and only from the child it created.

### The gate

The entry wraps `report` by name (`wrapTool` resolves at each request, `harness/agent.js:212-217`; the wrapper keeps the
name, since a rename drops its target). Enabling the entry is the switch. On `ready`:

- no `review` result → refused: call `review`;
- latest `fail` (a verdict with at least one witnessed defect) → refused: fix the defects and review again; after
  `rounds` failures (default 3, a count) the refusal text advises reporting `blocked`, naming the defects;
- latest `pass`, but the digest now differs → refused: files changed after the review.

A `fail` without a witnessed defect is refused by the `verdict` tool itself, so a reading-only suspicion cannot block.
Notes on a `pass` reach the coordinator, which weighs them.

**A wrong rejection gets one rebuttal.** When the builder believes a finding is wrong, it may answer it once with
evidence (a command and its output). The coordinator passes it as `review({ rebuttals })`, the one argument `review`
takes, one entry per finding; the next reviewer receives each finding with its rebuttal and decides it again. The
rebuttal does not reset the round count.

Only `ready` is gated. `blocked`, `failed` and `dropped` claim nothing finished. The core's `report.ts` is untouched.

## Placement verdicts (scope check against Pivot's own sources, 2026-11-20)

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

**Superseded 2026-11-24:** `write`/`edit` now take any path, as `bash` does (the check below cost turns on `/app` paths in stab-r5-navidrome). The table is the old behaviour.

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

Two consequences:

1. `bash` is not confined at all (`index.ts:114-124` builds it without the wrap), so a shell command can write anywhere.
   Confinement is a guard on the write tools, not a sandbox.
2. **`read` accepts absolute paths.** So a graph handoff may name an absolute input path: a producer writes
   `nodes/api/out.json` relative to its own cwd, and a consumer reads it by the absolute path its assignment names.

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

1. **Accept it.** `graph.json` is inside the review digest, so a graph a child rewrote after the review fails the
   gate, and the reviewer reads whatever the file holds at review time. Cheapest, and the bench will show whether it happens.
2. **Give the child a subdirectory** `nodes/<id>/` as its cwd via `configure({ cwd })`, so the graph file is one level
   up and `../` refuses it. Rejected: reading is not the problem, since `read` takes absolute paths (measured
   above). The problem is the **producer** side — a child
   whose cwd is `nodes/schema/` cannot write to `nodes/api/` at all, because `write` refuses `../`. Every node would be
   sealed into its own directory and the shared files a DAG exists to pass along become unwritable.
3. **Add `graph` to the parent's tool surface only** and keep it out of the child's `tools:` list. This is the honest
   fix: the parent writes the graph through a small tool rather than `write`, and a tool name the child does not have
   cannot be called. One more tool in the entry; no path trickery.

Recommendation: 3, writing to `<workDir>/.pivot/graph.json`, because it also gives the parent a place to validate the
graph (duplicate ids, cycles, parallel write conflicts) before dispatch, which a graph needs anyway. 1 remains a legitimate fallback if 3 costs more than the
bench justifies.

**Handoffs need no special path rule.** A producer and its consumer can name one exact output file, because the asymmetry in Pivot's tools supports it: a child writes
`nodes/api/out.json` relative to its cwd (`write` refuses absolute paths, which is what keeps a write inside the Ticket),
and a consumer reads the absolute path its assignment names (`read` accepts absolute paths). The rule to write into a
node's assignment is therefore: **produce with a relative path, consume with the absolute one.**

Note also what option 3 does *not* buy: a child with `bash` can still rewrite `graph.json`. That is why the parent
re-reads and re-audits the graph before every hand-off rather than trusting the file it wrote.

## The criteria graph

The graph is how the coordinator understands the request, and its nodes are the criteria; there is no second list.

- The request is split into numbered items. Each node carries `id`, `serves` (the items it is for), `scenario` (inputs
  and the observable result), `passCondition` (binary), `expectedEvidence` (what evidence shows it, and where), and
  `dependsOn`.
- The coordinator writes it through the parent-only `graph` tool to `<workDir>/.pivot/graph.json`. The tool rejects
  duplicate ids, cycles, and a node without a pass condition. The reviewer checks the items against the request; nothing refuses `ready` over the graph. **Superseded 2026-11-24 (see "Graph as a work plan"):** the graph now also carries node `scope`, and progress is kept as claims in `.pivot/progress.json`; the criteria-only reading and "records no progress" above are the older text.
- A criterion that cannot be written as a binary pass condition marks an unclear part of the request: the coordinator
  asks the person, all such questions in one round. When the person cannot answer, the coordinator records an explicit
  assumption on the node, and the report names it.
- Changing a criterion after work began is a recorded change with a reason. Evidence already produced is not
  relabelled to fit a new criterion.
- Two nodes that write the same file get an ordering edge. A planner child may propose the graph, but only the
  coordinator commits it, so the file has one writer.

How to split work and how to verify it are prompt guidance, not code. When the target repository carries its own
verification instructions (scripts, documented checks, a verification guide), the reviewer uses them; when it does not,
the reviewer checks each surface the change touches (HTTP, CLI, UI, files) directly and reports what it could not check.

## Graph as a work plan

2026-11-24. The graph is a work plan in mass-ulw's shape: a node is a unit of work with a scope (what it may touch and
what is out of bounds) and a pass condition. This supersedes the older reading that the graph records no progress.

- **Progress is a claim.** `graph update` records `pending`, `in_progress`, `claimed` or `failed` for a node, with an
  optional artifact and note, in `.pivot/progress.json`. There is no `done`: completion is the reviewer's judgment, as
  e2d3d3c decided when it removed `record`. A worker marking itself complete is not evidence.
- **Outside the review.** The digest covers `.pivot/graph.json` only, so a progress update after a passing review does
  not void it, and the reviewer input carries the graph text and never progress. Test:
  "progress the coordinator records never reaches the reviewer and never changes the digest".
- **Re-plan.** A new `plan` with a reason keeps progress for nodes whose definition did not change and resets a changed
  node and everything after it to `pending` (mass-ulw: a definition change invalidates the node and its dependents).
  Nothing gates on progress.
- **The reviewer blocks only** on a witnessed break of an item or a node pass condition, on input the request or a node
  scenario covers or a person would plausibly meet (reviewer prompt change, 7e32a6b).
- **Graph only when it earns its place:** two or more independently checkable deliverables, or a real ordering.
  Otherwise list the items.
- **Delegate when the write scope is disjoint and the brief costs less than the work.** The old text said "hand each
  node to a builder", which contradicted the delegation prompt ("only when it costs less than doing it here").

Evidence, the /tmp/dag-check run (inventory CLI, 5 requirements): the Executor planned 4 nodes that all wrote
`inventory.py` and built everything itself, so the hand-off rule was dead text. The run took 4 review rounds, with review
at 1638 s of 1981 s of work; defects D4 to D6 were out of scope of the request. Whether the new text changes that is
unmeasured: only unit tests ran, no bench.

## Review granularity

One final review of the whole result against every criterion is the default. A review per node is a bench axis, not a
default: it costs a conversation per node, and whether it raises correctness enough to pay is unmeasured.

## Bench

The bench measures the Executor's own quality on the dev set of the `experiment/benchmark` branch (20 items from
SpreadsheetBench 2, SkillsBench and SWE-Bench Pro):

- **correct**: items whose dataset verifier gives reward 1;
- **missed requirement**: wrong items whose audit classes the failure as a missed requirement.

The ground truth is each dataset's own verifier, run after the agent phase in a fresh container, so no part of this
system writes the answer; each item keeps its own time budget, so conditions get equal budgets. Reviewer only against
today runs first, then criteria graph plus reviewer, one run each; reviewer diversity (rungs 4 and 5 above) after that.
The plan, its noise threshold and its decision rules are in [dag-review-bench.md](dag-review-bench.md).

## Build order

Each step is checkable on its own, and each leaves the off path byte for byte unchanged while its entry is off
(AGENTS.md).

| Step | What lands | How it is checked |
|---|---|---|
| 1 | the subagent loader (`agents/*.md`, with `parseSkillFile`'s frontmatter reader) and `SubagentSpec` widened with optional `prompt` and `model` | a file yields name, tools, maxTurns, prompt and model; a spec without the new fields behaves as today; an empty `agents/` starts nothing |
| 2 | `delegate`: one child, `replay: "safe"`, found again through `scanConversations({ ownerTaskId })` | a kill mid-call reruns into the same child id; a child calling `report` is refused |
| 3 | the reviewer: `verdict`, `review()`, the refusal that keeps `verdict` to children, the digest | a scripted `fail` and `pass`; a parent's `verdict` refused; a reviewer that edits a file fails |
| 4 | the `report` wrap: review required, latest witnessed fail refused, digest after pass, rebuttal | entry off gives today's `report` results; a fail without a witness is refused by `verdict`; a pass with notes lets `ready` through |
| 5 | the `graph` tool and `.pivot/graph.json` with its audit (guidance; no `report` wrap) | a duplicate id, a cycle and a node without a pass condition are refused by the tool; `ready` without a graph passes |
| 6 | the bench image and runs R and D | off reproduces B0's prompt byte for byte; a lazy scripted session never reaches `completed` |

`docs/environments.md` gets a row for `review.rounds` at step 4, and the `report` wrap's refusal text is model-facing
wording, pinned by hash in the same commit (`packages/core/test/prompt-files.test.ts`).

## Cost, stated plainly

Per Ticket with review on: at least one extra conversation, one extra model with its own prompt, and roughly one extra
turn per round. A reviewed short Ticket likely doubles its token cost (an estimate from the codemode prompt-size
measurement, about 1 100 tokens per request for a similar tool). That is why the round limit and the off switch exist,
and why the graph needs a measured case.

## Not built here

- Nested subagents: one level, as the contract says.
- Peer sessions talking to each other (spec's "Not taken").
- Whether Main can trust a completion claim: Main's concern, out of this design's scope.
- Any core change. Everything above sits in Executor-scoped agent entries plus config.
- Moving `builtin-executor.ts` behind an entry (`structure/08`, waiting on issue 07): outside this design, and the
  bench does not need it.

## Open, for the owner

- `rounds`: 3 is the working default; 2 for a short Ticket is the alternative. A config value, not a design fork.
- Off switch: `extensions.<entryId>.enabled: false`, with a test per capability that off is byte for byte today.
