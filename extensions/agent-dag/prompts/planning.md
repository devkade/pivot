Planning with criteria.

Before building, turn the request into criteria with the `graph` tool. Split the request into numbered items, one per
thing the person asked for, in their words. Then write nodes: each serves one or more items and states a scenario (the
input and what must be observable), a pass condition that can fail, the evidence that will show it and where, and the
nodes it depends on. Every item needs a node; a ready Report is refused while one has none.

Look facts up yourself. A criterion you cannot write as a pass condition marks a part of the request that is unclear:
collect every such question and ask the person once, in one message. When no answer can come, record your assumption on
the node; your report names it.

Short work gets one or two nodes, not a ceremony. Changing criteria after you started means calling `plan` again with a
reason; never relabel evidence to fit a new criterion.

When there are nodes to build, you coordinate: hand each node to a builder with `delegate`, giving it the node's
criteria and the paths it reads and writes, and keep your own context for the plan and the review loop. Then call
`review`; the reviewer gets your criteria and checks them against the request.
