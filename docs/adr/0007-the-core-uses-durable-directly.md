# The core uses pi-durable directly, with no storage port

Pivot core calls pi-durable directly instead of wrapping it in a Store port. The only thing that varies under it, the storage backend, is already a seam inside Durable (`MemoryStorage` for tests, SQLite in production), so a Pivot port would have one adapter and pass everything through. The risk that the experimental Durable API changes is contained by the core's interface instead: it speaks only glossary terms (ticketId, threadKey, Report states) and never exposes task IDs, latches, request IDs, or document layout.

## Considered Options

- **Hide Durable behind a Store port** (decided earlier, then replaced): originally meant to hedge two unknowns, whether host code could open commits directly (since confirmed) and API churn.

## Consequences

- Storage, clock, models (pi-ai), execution environment, and telemetry are passed to the Harness at startup, as Pi does.
- When Durable changes, the edits stay inside the core implementation.
- The core interface has eight entry points: receive, createTicket, deliver, reply, report, stop, retry, and read.
