# Completion is the Executor's job; Pivot does not judge it

An Executor Session checks its own work and reports Ready, and Pivot ends the Ticket as Completed without any verification step of its own. We follow the DeepSeek superagent prototype here: neither the Main Session nor a separate component judges completion, because a host-level verifier would need to understand every kind of work Pivot takes on, and the Executor already has the context to check it.

## Considered Options

- **A Verification component outside the Router** (decided earlier the same day, then replaced): a deterministic checker reads completion signals such as file conditions and command results. Rejected because it pulled task-specific judgment into Pivot and left open what happens on failure.
- **The Main Session verifies**: rejected because the Main Session must stay fast and never do the work itself.

## Consequences

- The core has no `verified` command, no verify task, and no Verifier seam.
- An unfinished draft is reported as Blocked (with what is left), and work with nothing for a person to do is reported as Dropped.
- How an Executor checks its work (signals, a review subagent, an `onYield` hook) belongs to the Executor plugin.
- Without host enforcement, completion quality depends on the Executor's prompt and plugin.

Evidence: [superagent code analysis](../../.re0/research/agent-systems/deepseek-super-agent/code-analysis.md) (sections 3, 9.2, 16).
