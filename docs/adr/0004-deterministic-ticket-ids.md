# Ticket IDs are deterministic, not Durable task IDs

A Ticket's ID is computed from the Trigger that started it: `ticketId = key(source instance, start Trigger id, index)`, where the index separates several Tickets created from one message and `key` hashes its inputs. Calling createTicket twice for the same message yields the same Ticket, and the ID survives Resume, which creates a new Durable task.

## Considered Options

- **Use the first Ticket task's Durable ID**: no extra rule, but no idempotency for a retried create, a changing task ID on Resume, and a dependency on Durable's numbering.

## Consequences

- Resumed tasks carry the same ticketId and the previous task ID (`prev`) in their input.
- The start Trigger's Disposition records the ticketId.
- Finding the live task for a ticketId means listing Ticket tasks and filtering by input, because `scanTasks` cannot filter on input.
