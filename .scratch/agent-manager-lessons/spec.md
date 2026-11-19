# Lessons from Untangle's manager-agent setup

Status: needs-triage

**Source:** Ryan Carson, "how we build with agents at Untangle", AI Engineer talk
(https://x.com/ryancarson/status/2120236734021587038, video https://www.youtube.com/watch?v=BTtyguoPvBU), read on
2026-11-18 from the transcript. Everything below about Untangle is what the talk says, not something we measured.

## Their setup

- A person talks (mostly by voice) to one **manager** session that never writes code. It pulls work from a Linear board:
  one ticket is one PR, picked in dependency order.
- The manager runs 5-25 **builder** sessions at once (about 20 usually). The person never talks to a builder. The
  limit on how many builders run at once is how well the person can follow the manager.
- A scheduled automation (every 15 minutes) makes the manager read every builder and push it along. Their reason: the
  manager will not do it reliably on its own.
- Each builder loops with a **review agent** at most 3 times. Bugs still open after that go up to the manager, and from
  there to the person if the manager cannot settle them. A child **QA agent** runs separately.
- Every builder records a **video** of the feature working with green/red test results. The one human gate is a
  person watching that video before saying ship.
- Each person has one or two manager sessions. Sessions message each other directly. A shared **merge queue manager**
  session coordinates what collides across PRs (database migration numbers, merge order) on top of GitHub merge queues.
- All of it runs on cloud agents (Devin), not local checkouts.

## What Pivot already shares

- People reach the work only through Main: the talk's "never talk to the builders" matches taking fan-out out of `main`
  (roadmap, 2026-11-11).
- Main has no work tools, like their manager.
- Periodic oversight is mechanical, not left to the model: Progress heartbeats and the Watchdog sidecar.

## Lessons, one issue each

1. [01-ready-carries-evidence](issues/01-ready-carries-evidence.md): a Ready Report carries evidence a person can look
   at, without Pivot judging completion.
2. [02-repeated-failure-limit](issues/02-repeated-failure-limit.md): a bounded self-check loop that escalates to
   Blocked or Attention.
3. [03-shared-resource-coordination](issues/03-shared-resource-coordination.md): concurrent Tickets on one repository
   need something to order migrations, branches and merges.
4. [04-executor-runs-a-subagent-dag](issues/04-executor-runs-a-subagent-dag.md): the Executor splits large work into a
   DAG of Subagents inside one Ticket. Needs a Subagent tool first.
5. [05-main-answers-technical-questions](issues/05-main-answers-technical-questions.md): Main answers an Executor's
   technical question itself and sends only judgement calls to the person.

Suggested order: 01 first. It needs no core change (Report wording and the Executor prompt) and does the most to make
a person trust a Ready.

## Not taken

- **Sessions messaging each other freely.** Pivot keeps Executor Sessions isolated, and Correlation never routes. Talk
  between sessions that leaves no record would blur Recovery and Disposition. If 03 needs a channel between Tickets, it
  should be one recorded path, not peer chat.
- **Voice interface, hiring process.** Out of Pivot's scope.

## Target shape (agreed 2026-11-18)

```
person -- Thread -- Main (no work tools; read/bash)
                     | sorts Executor questions: technical ones answered by Main, judgement calls to the person (05)
                     v
             Executor Session xN
               - large work: a DAG of Subagents inside the Ticket (04)
               - build
               - Subagent review, at most K rounds, then Blocked with what still fails (02)
               - Subagent QA
               - Ready + evidence: what was checked, test output, screenshots, PR link (01)
                     |
             shared-resource coordination: one recorded path (migration numbers, merge order) (03)
Watchdog (sidecar): finds stalled Tickets and silent Executors, tells Main
```

## Scenarios

- **A. One feature.** Request, Ticket, Executor builds, two review rounds, QA, Ready with evidence, Main relays it,
  the person looks. Recommended: Ready still ends the Ticket Completed; a problem the person finds is a Resume (01).
- **B. Review limit reached.** A test still fails after three rounds. The Executor reports Blocked with the failure and
  what it tried; the person answers ("flaky, skip it and file an issue") and the Ticket continues (02).
- **C. Technical question.** The Executor raises Attention: "Prisma or raw SQL?". Main answers from the repo's rules and
  code and the Thread shows one line, "Main answered: ...". Only policy or product questions reach the person (05).
- **D. Splitting a large request.** "Add subscription billing" is one Ticket. Its Executor plans schema, API and UI
  nodes with schema -> API -> UI, runs independent branches as Subagents at once, starts a node only when its upstream
  output is checked, and ends with a check of the whole goal before Ready (04). Tickets that wait on each other come
  later, if ever (06).
- **E. Collision between concurrent Tickets.** T2 and another person's T7 both create migration `0042`; the later merge
  breaks. Find a real case first (03). Inside one Ticket's DAG, a shared write scope becomes an ordering edge (04).
- **F. Stalled work.** No Progress for 20 minutes; the Watchdog tells Main, which tells the Thread. Whether the Watchdog
  should also push the work along, as Untangle's sweep does, is a separate decision.
