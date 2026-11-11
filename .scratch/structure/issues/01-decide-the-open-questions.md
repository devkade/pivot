# Decide what the design left open

Status: ready-for-human
Type: grilling

The design (`.scratch/structure/{spec.md,rationale.md,sketch.ts}`) is signed off except for four questions. Each answer
changes a ticket below, so this one comes first.

## Questions

1. **The read surface's owner.** The sketch serves reads from the host (`readOf`), and a desktop app or a second UI reads
   them as a client. Does a future surface have to *provide* reads itself (`read` as an attach point), or is every reader
   an HTTP client of the host for good?
2. **`retry_ticket`.** Does the tool stay? `StallKind` can ask for a retry without a tool existing, so the tool is a
   second way to ask for the same thing (`.scratch/slim-core/review.md` left it `ask`).
3. **The stored `"operator"` id.** Alias it at the read boundary, or rewrite it once in the core's migration?
4. **Three from the one-server pass**: is "the page recovers after one reconnect" the accepted proof that replaced the
   console's SIGKILL journey; what does `server.enabled: false` answer; should a bad server change roll back by itself?

## Done when

Each answer is one line here, and tickets 10 and 12 (and 6, if the answer changes admission) carry it.
