Plan a Ticket's work as a card the core judges completion by. One call writes the whole card; a later call replaces it with a new revision.

Main writes the plan before `create_ticket` and passes its `planId` to it: a Ticket opens only from an approved card. With approval on the card waits for a person; off approves it as written, except a revision that weakens the criteria, which always waits for a person.

- `goal`: the brief in one sentence. It must use words from the brief; the core refuses a plan about another job.
- `inputs`: what the work starts from — the request, the files, the data.
- `deliverables`: paths inside the Ticket's working directory; relative, never absolute or outside it. Say whether each must exist.
- `stop`: when the work is done, and what must not be done.
- `criteria`: at least one, each with a `kind` and a `check`:
  - `command`: `check.cmd` (argv, no shell) and the exit code that passes (`check.expect`, default 0), optionally `check.pattern` in the output.
  - `artifact`: `check.path` inside the working directory (with optional `check.sha256`) or `check.pr` for a pull request that must be open; give at least one.
  - `owner`: `check.evidence` — the evidence a person's judgement needs, such as a screenshot, a quoted diff or a run.
  Use `owner` only for what only a person can judge (a look, a judgement call). Anything a command can settle is a
  `command`: "the diff touches nothing outside slug.py" is `git diff --quiet main -- . ':!slug.py'` with exit 0, not an
  owner criterion. A required owner criterion holds completion until the person confirms it in the console; a reject
  comes back to the Executor with the person's reason, under the same retry rules as a failed check.
  `required: false` records a criterion without blocking completion.
- `nonGoals`, `assumptions`, `risks`: what the plan leaves out, what you could not confirm, what could go wrong.

To attach a plan to a Ticket that already runs, or revise its card, pass its `ticketId`. The creation card is the baseline: deleting a criterion, making a required one optional, or changing a check weakens it and needs a person; with approval off a stronger revision applies at once. Pass the `rev` you read to replace a card; a write that changes nothing needs none.

An Executor never writes the card: its call is a proposal to Main, which reads the message and writes the revision with `ticketId`. Say what changed and why in the proposal, in the person's language.
