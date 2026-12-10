Write a replacement plan for a Ticket still waiting for approval. After a rejection, fix the reason the person gave. The Ticket has not started; the new plan waits for approval.

Fix what the rejection named and keep what it did not. `ticketId` is the id the rejection names. Every criterion carries its check: a command the core runs in the Ticket's working directory, an artifact path that must exist, or an owner criterion with the reason a person must judge it. A criterion with no check is refused, and so is a path outside the working directory.
