Plan the Ticket's work as a card the core judges completion by. One call writes the whole card; a later call replaces it with a new revision.

Write it after `create_ticket` and before the work starts.

- `goal`: the brief in one sentence. It must use words from the brief; the core refuses a plan about another job.
- `inputs`: what the work starts from — the request, the files, the data.
- `deliverables`: paths inside the Ticket's working directory; relative, never absolute or outside it. Say whether each must exist.
- `stop`: when the work is done, and what must not be done.
- `criteria`: at least one, each with a `kind` and a `check`:
  - `command`: `check.cmd` (argv, no shell) and the exit code that passes (`check.expect`, default 0), optionally `check.pattern` in the output.
  - `artifact`: `check.path` inside the working directory (with optional `check.sha256`) or `check.pr` for a pull request that must be open; give at least one.
  - `owner`: `check.evidence` — the evidence a person's judgement needs, such as a screenshot, a quoted diff or a run.
  `required: false` records a criterion without blocking completion.
- `nonGoals`, `assumptions`, `risks`: what the plan leaves out, what you could not confirm, what could go wrong.

An Executor may plan its own Ticket (omit `ticketId`) to ask for a change: the write becomes a new revision and, with approval on, waits for a person. When the card already exists and you replace it, pass the `rev` you read; a stale or missing revision is refused, while a write that changes nothing needs none.
