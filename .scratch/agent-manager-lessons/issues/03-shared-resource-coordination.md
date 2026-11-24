# Coordinate shared resources across concurrent Tickets

Status: needs-triage
Type: research

**From:** [spec](../spec.md), lesson 3. Untangle runs a dedicated merge queue manager session because concurrent PRs
kept colliding on database migration numbers and merge order.

**Today:** Pivot runs Tickets concurrently (slice S3) and keeps them isolated. Nothing orders work that touches the
same repository: branch names, migration numbers, merge order. Executor isolation beyond the filtered shell is
deferred (roadmap).

**Questions:**
- Does this happen yet? Find a real case in prod Tickets before designing anything.
- Is it an Executor concern (a lock or queue the Executor extension owns), an Agent attach point tool, or a separate
  long-lived role? It must not become free messaging between Executor Sessions (see the spec's "Not taken").
- Overlaps with 04: ordering might be enough without a coordinator.
