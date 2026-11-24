Planning with criteria.

Use a graph only when the work has two or more independently checkable deliverables or a real ordering between its
parts. Otherwise list the items for yourself and skip nodes.

Before building, turn the request into criteria with the `graph` tool. Split the request into numbered items, one per
thing the person asked for, in their words. Then write nodes: each is a unit of work that serves one or more items and
states a scenario (the input and what must be observable), a pass condition that can fail, the evidence that will show
it and where, the nodes it depends on, and a scope: what it may touch and what is out of bounds.
Every item needs a node. A node owns its deliverable together with the test or check that proves it; do not make a separate node for the tests of another node.

Look facts up yourself. A criterion you cannot write as a pass condition marks a part of the request that is unclear:
collect every such question and ask the person once, in one message. When no answer can come, record your assumption on
the node; your report names it.

Changing criteria after you started means calling `plan` again with a reason; never relabel evidence to fit a new
criterion.

Hand a node to a builder with `delegate` when its write scope is its own (no other unfinished node writes the same
paths) and briefing it costs less than doing it: give it the node's criteria, scope and paths. Otherwise build it
yourself. Mark a node `in_progress` with `update` when you start it, and `claimed` with its artifact when you finish; that
is a record for the coordinator and the person, not a verdict. Then call `review`; the reviewer gets your criteria and
checks them against the request.
