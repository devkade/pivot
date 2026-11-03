# A Ticket is a Durable task that waits on a latch

Each open period of a Ticket is one pi-durable task. It owns the Executor Session conversation and waits (`waiting`) on a child latch task; when a Report arrives, the core writes the result and aborts the latch, which wakes the Ticket task so it can end. Information that must outlive the Ticket lives in the task's input and outcome, because task-scoped documents disappear when a task becomes terminal.

## Considered Options

- **Derive all state from Durable records, no ledger** (an earlier choice): Threads, Subscriptions, deduplication, and receipts have no natural home in a single job's records.
- **A full set of Pivot documents including a Ticket document and an open-Ticket index**: duplicates what Durable already knows and adds index writes.
- **Short polling sleeps instead of a latch**: simpler semantics but adds latency and commits; Durable has no API to wake a specific task from outside.

## Consequences

- State locations: immutable Ticket facts (ticketId, start message, start Thread) in the task input; the result in the task outcome; Attention and the latest Report in a task-scoped document; open Tickets via `scanTasks`; Triggers, Threads with Subscriptions, Receipts, and Source cursors in Pivot session documents.
- A terminal task cannot run again, so Resume creates a new Ticket task with the same ticketId and reuses the existing Executor Session conversation.
- The conversation stays owned by the first, terminal task, so `stop` must abort the conversation directly as well as the Ticket task.
- An ended Ticket's conversation is sealed (`configure(model: null)`) after its run finishes, and unsealed on Resume; only the core's delivery task submits to Executor conversations.
- A task must not end in the same commit that creates its owned conversation.

Evidence: [spikes exp10, exp10b, exp11](../../.re0/iteration/v2-pi-native-gateway/1st-design/spikes/), [architect grounding R2/F5](../../.re0/iteration/v2-pi-native-gateway/1st-design/architect-grounding.md).
