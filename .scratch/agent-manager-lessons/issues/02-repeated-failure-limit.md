# Bound the self-check loop and escalate when it runs out

Status: needs-triage
Type: research

**From:** [spec](../spec.md), lesson 2. Untangle lets a builder loop with its review agent at most 3 times. What is
still broken goes up to the manager, then to the person.

**Today:** the roadmap's 2nd milestone lists "repeated-failure limits", and nothing in `packages/core/src` implements
one (checked 2026-11-18 by grep). An Executor Session can keep retrying its own check for as long as its Assignment
runs.

**Idea:** a count of self-check or review rounds per Assignment. When the count runs out, the Executor reports Blocked
(or raises an Attention question) with what still fails, instead of looping.

**Architecture:** the only bound today is the Built-in Executor's self-check loop (`builtin-self-check.ts`,
`MAX_NUDGES = 2`): a run that ends without any Report is nudged twice, then reported failed. Review rounds happen inside
the Executor, where the core sees only Reports, so a round limit is an Executor rule. For the Built-in Executor it
belongs with 04's DAG rules (one replacement per node, then Blocked); an outside-agent Executor keeps its own. A core
tunable is not needed unless the core is to count something it can see, such as Assignments retried after `failed`.

**Questions:**
- Where is the count enforced: Executor prompt only, or counted by the core from Reports?
- Per AGENTS.md a new tunable is a count with its default in the schema description and a row in
  `docs/environments.md`; an off/default value must leave behaviour byte for byte unchanged, with a test.
- Blocked or Attention: does work that does not need the answer continue?
