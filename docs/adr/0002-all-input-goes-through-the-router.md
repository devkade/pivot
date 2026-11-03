# In the 1st milestone, every input goes through the Router

Every Trigger, including follow-ups in a Thread that already belongs to a Ticket, goes to the Router. The Router's deterministic part attaches candidate Tickets from the Thread's Subscriptions, and the Main Session decides whether to deliver to a Ticket, create a new Ticket, or reply directly. It does not connect automatically even when there is only one candidate. We chose one entry point and one decision maker over the superagent's direct pass-through, accepting more Main Session turns.

## Considered Options

- **Fan-out to the Executor only** (superagent): follow-ups skip the Main Session. Faster and cheaper, but the Main Session loses track of direction changes, and it needs extra mechanisms: Executors replying directly and handing back misrouted messages.
- **Fan-out plus a notice to the Main Session**: two paths to keep consistent.

## Consequences

- The article's ablation found completion time almost unchanged without pass-through (p50 12.6 vs 12.4 min), with about 30% more Router decisions and 37% more cache-read tokens.
- The Main Session's context grows faster, so compaction and read tools for old Tickets and Threads (slice S8) matter more.
- No Executor direct replies and no handback in the 1st milestone. Fan-out stays a defined option for later.

Evidence: [reading notes 8.1](../../.re0/research/agent-systems/deepseek-super-agent/reading-notes.md), [case comparison](../../.re0/research/agent-systems/deepseek-super-agent/cases.md).
