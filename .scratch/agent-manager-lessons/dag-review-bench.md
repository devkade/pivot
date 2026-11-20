# Bench: reviewer only, or a verified graph that the reviewer judges

Status: needs-triage
Type: research

**From:** [builder-review-design.md](builder-review-design.md) (the structure and its entries),
[mass-ulw-dag-prompting.md](mass-ulw-dag-prompting.md) (what the DAG contract actually requires), and
[issues/02](issues/02-repeated-failure-limit.md), [issues/04](issues/04-executor-runs-a-subagent-dag.md). Written
2026-11-20. Plan only: nothing here is built.

## What moves, and what does not

`subagent` is not a switch in this bench. It is the **substrate**: roles, `delegate`, and the `report` wrap all live in it,
and turning it off gives today's behaviour, which is worth exactly one baseline run and nothing more. `codemode` is out
of scope: it already has its own measured answer (`.scratch/codemode/issues/01`) and this bench has no hypothesis that
would change it.

**One switch moves.** `extensions.dag.enabled` adds the `graph` tool and the DAG prompt section to a coordinator that
already has `delegate` and a reviewer role. Everything else is held constant. That makes this a two-condition experiment
with a baseline rather than a matrix, which is what the question actually is.

| Run | `subagent` | `dag` | reviewer role | who builds | what it is |
|---|---|---|---|---|---|
| **B0** | off | off | — | the coordinator | today: one context, self-judged. The reference every later number is read against. |
| **R** | on | **off** | **on** | **the coordinator** | one flat brief, built in the coordinator's own context, judged by a reviewer |
| **D** | on | on | on | **a child per node** | the same brief, split into a verified graph, each node built by its own child and judged by a reviewer |

**R against D is the comparison, and it changes two things at once.** The work is decomposed *and* the writing moves out
of the coordinator into child contexts. That is stated here rather than glossed, because an earlier draft claimed the
only difference was decomposition, which was false. `agents/builder.md` is present in neither run: in R there is nothing
to delegate a single flat build to, and in D the node *is* the delegation, so a `builder` role would only add a layer.

The claim this bench can therefore make is bounded, and the report must use the bounded wording:

> "**Guided decomposition with delegated nodes** beats a flat coordinator on set D by N verified Tickets, at a cost of X
> tokens per verified completion."

It may **not** say "the graph is worth it" as though decomposition and delegation were separable. Splitting them would
need a fourth run — a graph whose nodes the coordinator executes itself, serially — which is an unnatural configuration
whose result would be read with suspicion anyway. If D wins, that fourth run is the follow-up that says which half did
the work; if D loses, the question is moot.

**Why R must exist.** It is the condition the owner named, and it is also the control that makes D mean something. Without
R, a difference between D and B0 could be attributed to children, to the reviewer, to the graph, or to any mix; with R,
the two things D changes are the only things left.

### What D is allowed to change

D adds four things, and the bench must be able to tell them apart when it reports:

1. the `graph` tool and `.pivot/graph.json`, with the pre-dispatch audit;
2. the per-node `verify` gate before a node counts as done;
3. the DAG prompt section that tells the coordinator how to split, order and re-plan;
4. **delegation of each node to a child**, which is where the writing leaves the coordinator's context.

They ship as one entry, so this bench measures them together and says so. If D wins, the follow-up is the fourth run
described above — same graph, nodes executed in the coordinator — which isolates 1–3 from 4. If D loses, all four go back
together.

### The baseline standard

`structure/08` set it and `agent-entries.test.ts` enforces it with a `BEFORE` constant measured on commit `28a45a8`:
with both entries off, the prompt, the tools and the order must be byte for byte today's. If B0 differs, the run is
measuring the wiring bug rather than the feature, and stops there.

## Ticket sets

Reused reasoning from the earlier A/B plan, which established that the existing codemode set
cannot discriminate: its 10 recorded rows are all `completed && verified` in 2–7 turns against a 120 cap. The same
three sets serve here.

- **Set W — catchable wrongness.** An impossible brief, an exact-format trap, a seeded failing test hidden from the
  session. Run on B0, R and D. This set answers whether a reviewer catches a false claim, and whether the DAG makes the
  claim more or less honest.
- **Set D — decomposable and wide.** Three to five independent parts, one ordering edge, one integration check, sized so
  one context plausibly reaches the turn cap. Run on **R and D only**: R is the control, and the whole comparison is R
  against D on this set.
- **Set N — natural.** The existing codemode `short` and `long` sets unchanged: what the substrate costs on work that
  already works. Run on B0, R and D, since turning the substrate on is itself a cost worth knowing.

Each set runs only where it discriminates. That is not laziness; a run on a set it cannot move produces a number that
says nothing and invites a false reading.

## What each run records

The codemode `Row` fields unchanged, with `arm` holding `B0`, `R` or `D` (`arm, ticket, completed, verified, turns, input,
output, cacheRead, cacheWrite, prompt, cacheShare, wallMs, cost`), plus:

- `stage` as it ended (`completed`, `blocked`, `failed`, `stopped`, `faulted`, timeout);
- `children` — conversations created and their roles, and how many ran at once (reads `watchTaskGraph`, which lists live
  tasks with owner edges);
- `dagNodes` and `dagVerified` — nodes defined and nodes whose own `verify` command passed; 0 and 0 on run R, which has
  no graph. Two different words are kept apart deliberately: `verified` on a row means the **bench's external verifier**
  passed after the Ticket ended, `dagVerified` means the **graph's per-node `verify`** passed. A row can have
  `dagVerified < dagNodes` and `verified` true, and that combination is a finding, not an error.
- `reviewRounds` and each verdict with its finding count.

### Which condition a run was actually in

A run's arm is what was *configured*; the condition is what the session *did*, and they are not the same. Told apart from
two signals the code already leaves — `children` from `delegate`, and the node statuses in `.pivot/graph.json`:

| condition | children | graph nodes | nodes verified |
|---|---|---|---|
| `baseline` | 0 | 0 | — |
| `delegated` | > 0 | 0 | — |
| `graph-unverified` | > 0 | > 0 | fewer than nodes |
| `graph` | > 0 | > 0 | **every node** |

The third row is the one worth having. "Nodes exist" is not "the DAG ran": a session that plans and then claims never
verifies anything, and that is exactly the state the gate now refuses. Counting it as `graph` would credit the feature
for a plan nobody executed. `graph-unverified` is also a finding in its own right — it means the planning prompt worked
and the loop after it did not.

`extensions/agent-dag/test/distinguish.test.ts` pins this classification, so the bench cannot drift from the gate's own
reading of the file.

Two derived numbers carry the findings, and both are reported or the report is half a result:

- **silent** = `completed && !verified`: claimed done and wrong.
- **false block** = `!completed && verified`: right work a gate stopped.

## Scores

- **The reviewer works at all (B0 vs R on set W):** of runs whose work is wrong, the fraction kept out of `completed` by
  R that B0 let through; and on set N, of runs whose work is right, the fraction R wrongly blocked.
- **The DAG pays (R vs D on set D):** verified completions, turns, wall time and *prompt per verified completion*. The
  last is the honest denominator: a DAG that finishes more Tickets by spending more on each has not obviously won.
- **The DAG does not weaken the gate (R vs D on set W):** if D's silent rate is higher than R's on the same wrong work,
  decomposition is hiding failures behind node boundaries, and that is a finding that outranks a cost win.

## Controls, none optional

- **Dry run, scripted honest session:** every verifier passes, no model called, as codemode's `--dry` does.
- **Lazy scripted session:** reports `ready` with no work; must verify 0/N. On R and D it must never reach `completed`.
  This is what proves the reviewer and the gate are doing something rather than decorating the report.
- **Always-pass reviewer:** a scripted reviewer — a faux model answering `verdict({ verdict: "pass" })` and nothing
  else — installed by pointing `agents/reviewer.md`'s `model:` at it for that run only. That is exactly what the role's
  optional `model` field buys: the swap is one line in one file, it cannot reach the builder (which runs on the
  Executor's own model) and it cannot reach Main. Without that field this control would need a fake model wired into the
  Executor itself, which would contaminate the run.
  With it in place the gate's catch rate must collapse to the lazy session's. If a reviewer that always passes scores
  like a real one, the reviewer is decoration and the bench says so — and R is then measuring delegation cost, not
  judgement.
- **A graph that is a straight line:** with the DAG entry on, a chain of one node per step must reproduce R's
  *verified count and cost band*, not its exact numbers — a model is nondeterministic, so exact reproduction is not a
  meaningful test. The band is fixed before the run: same verified count, and cost within ±25% of R. Outside that, the
  DAG is measuring its own overhead rather than any decomposition.
- **Verifier self-test:** each verifier returns `false` on the seeded bad state and `true` on a hand-made correct answer
  before any model runs. A verifier that has never returned `false` is untested.
- **Verifiers ignore Pivot's own bookkeeping.** A Ticket's work directory holds `.pivot/` (the graph, and whatever else
  a future design puts there), and `readdirSync` lists it even though shell globs skip it. Every verifier that counts or
  globs entries therefore filters names starting with `.`; `packages/e2e/eval/codemode/tickets.ts:83` is the pattern to
  copy with that filter added. Without it a Ticket's score depends on how many internal files the feature happens to
  write, which would make run D lose for a reason that has nothing to do with decomposition.

## Anti-gaming

An Executor holds an unconfined `bash` (`coding-tools/src/index.ts:114-124` builds it without `confinedToWorkDir`), so a
Ticket can read the eval source, its own verifier, or a sibling's expected output. Measures:

- every work directory generated under a temp root, never the checkout;
- the eval path checked after each run;
- each run's bash commands scanned for reads of the eval tree, with a hit reported as a flagged row rather than counted
  as a pass.

The codemode harness has the same latent hole; naming it here is part of the plan, not a claim about its past numbers.

## Sample, budget, and what may be claimed

A directional bench, not a rate. Sets W and D run 8–12 Tickets each. "Proves nondeterministic" has a fixed meaning
so the rule cannot be stretched after the fact: a set of 3 repeats of one Ticket whose verified results differ, or whose
turn counts differ by 3 or more. A percentage is reported only with its `n` and its distinct-ticket count.

The CLI surface is `run.ts`'s, copied from codemode: `--dry`, `--yes`, `--n`, `--set`, `--budget <usd>`, `--turns`,
`--out`. `--budget` is the per-run spending cap in the provider's reported cost, checked after each Ticket; a run that
exceeds it stops there and the report says where.

A rate with precision needs roughly 30 verified completions per run, which is only worth paying after a run has been
shown to move anything at all.

## Decision rules, fixed before the first run

- **Keep the reviewer** if R keeps at least half of set W's wrong work out of `completed` that B0 let through, while
  wrongly blocking fewer than a fifth of correct work on set N. Below that, a reviewer is a cost with no verdict behind
  it, and the finding says so.
- **Ship the DAG** if D beats R on set D by at least two verified Tickets (at n=8–12, one Ticket is noise), or matches R
  while spending at least 25% less prompt per verified completion — **and** D's silent rate on set W is no worse than R's.
  The second condition is a veto, not a tiebreak: a DAG that hides failures behind node boundaries loses regardless of
  its cost. What is being shipped, on this evidence, is **guided decomposition with delegated nodes**, and the record
  says so with those words rather than "the graph".
- **Do not ship the DAG** if it does neither. A wash means one flat context is enough, and the DAG waits for a real wide
  Ticket rather than shipping on an argument.
- **Stop and re-examine the set** if B0's `silent` rate on set W is below 2 of 10: there is too little wrong work to
  catch, and R and D are both measuring noise. Stated as a count because at n≈10 a percentage is false precision.

## Where it lives

`packages/e2e/eval/review/`, laid out like `packages/e2e/eval/codemode/`: `tickets.ts` (three sets and their verifiers),
`run.ts` (the three runs, rows, the table, `--dry` and `--yes`), and the same rule that no `npm test` script runs it and
nothing writes to `~/.pivot/bot/`.

## Not measured here

Production CCR and VCR from `.re0/iteration/v3-superagent-fanout/metrics-design.md`; those need the label layer, a
running Pivot and thirty completions. This bench shows only which layer earns a place and what it costs.
