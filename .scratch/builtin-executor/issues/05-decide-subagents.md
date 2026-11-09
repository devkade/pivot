# Decide whether the Built-in Executor gets subagents

Status: needs-triage
Type: grilling

## Question

The glossary defines **Subagent** ("a sub-agent an Executor Session splits work off to; it reports only to its own Executor Session"), but the Built-in Executor has none (not found in code). Should it get a `task`-like tool?

## Reference

Pots' children (`src/agent/children.ts`, read): a child is its own Durable conversation owned by an anchor task; a reporter task delivers each message and reports the answer to the main agent exactly once across restarts; a stopped child reports nothing more; a cap on how many work at once. Batty's workers and Ultimate's coordinator/worker split are other shapes.

## To settle

Whether the need is real in Pivot's use (a Ticket that would benefit from parallel parts); how a child's work reaches the Ticket's `report`; how `stop` on the Ticket stops its children; whether children count toward any limit; cost per Ticket.
