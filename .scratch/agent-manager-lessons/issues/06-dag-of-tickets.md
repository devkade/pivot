# A DAG of Tickets

Status: needs-triage
Type: research
Deferred: no real case of one Ticket waiting on another yet; start with 04

**From:** [spec](../spec.md), scenario D. Kept for when a node outgrows one Executor Session: hours of work, a different
Executor or model per node, or a person's approval between nodes.

**Today:** a Ticket has no relation to other Tickets other than sharing Threads (Subscriptions).

Prior art (mass-ulw, omo, omp's `agent()`/`wait()`) is in [04](04-executor-runs-a-subagent-dag.md).

## Mapping to Pivot

| DAG idea | Pivot today | Gap |
|---|---|---|
| node | Ticket | none |
| run / graph | none | a record that groups Tickets |
| `dependsOn` | none | an edge between Tickets |
| node waits until ready | a Ticket's start phase already waits while its Executor is unavailable | wait on upstream Tickets too |
| verified complete | Ready ends the Ticket Completed, unjudged | 01's evidence is what a consumer checks |
| handoff by file | Executor Sessions are isolated | upstream Ready evidence (PR link, artifacts) goes into the downstream brief |
| one replacement per node | none | 02's limit |
| blocked ancestor holds descendants only | none | an upstream Dropped/Stopped holds its descendants as Blocked |
| durable graph and ledger | Durable is the source of truth | the edges must live there, not in Main's context |
| final verification stage | none | a last node that checks the whole graph's goal |

## Smallest version, when it is needed

Keep the edges in the core, not in Main's memory: Main's conversation compacts, and mass-ulw persists its graph for
that reason. `create_ticket` takes ids of existing Tickets it depends on (so no cycle can form); the new Ticket's start
phase waits until each is Completed, as it already waits for an unavailable Executor; an upstream Dropped or Stopped
leaves it Blocked with a notice; the core appends the upstream Ready Reports to its brief.

## Questions

- Does a graph need its own record (a name, a final check node, one Thread for the whole graph)? It needs a GLOSSARY
  term if it gets one.
- How does Recovery treat a waiting Ticket?
- Does a Resume of an upstream Ticket invalidate Completed descendants?

## Revisit when

A Ticket run under 04 is too long or too mixed for one Executor Session.
