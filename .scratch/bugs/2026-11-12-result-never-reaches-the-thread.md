# A Ticket's result reaches the person by luck, not by rule

Status: resolved
Type: bug
Found by: verify-pivot run `~/.pivot-dev/verify/20261112-012254` (HEAD `d2cbf78`, paved with `e7d78c7`)
Affects: `main` as well as `refactor/slim-core-tools` — the rule was set by `1501745`, which is on both

## What happened

1. A person @mentioned Pivot in #pivot-verify. The Ticket opened, the ack was posted, the Executor worked, the Report
   was recorded, `pivot.ticket` says `outcome: completed` — and **nothing reached the thread**. The thread holds the
   starter and the ack and ends there.
   - Evidence: `evidence/transcript-new-ticket.txt` (2 messages), `evidence/spans.txt` (the only
     `pivot.outbox.send` is `messageId=ack:46cee3088d56f760`), `evidence/host.log`.
   - Main recorded the result as its own prose instead (`evidence/state/pivot.sqlite`, conversation 1, the run after
     the `pivot.report` relay: "Done — `hello.txt` now contains `hi` …"), and that text was never delivered.
2. A second request, typed into the same Ticket from the console (`POST /api/deliver`), resumed it and this time a post
   appeared — but in the **channel** (`discord:1567571108138319872`), not in the Ticket's thread.
   - Evidence: `evidence/console-deliver.txt`, `evidence/host.log` (`receipt sent … thread=discord:1567571108138319872`),
     the channel's last message.

Both are one question: which Thread a Report's answer goes to, and who is obliged to answer it.

## Why the code allows it

- `report.ts` never queues a Receipt. It only submits a `pivot.report` card to the Main Session, so the Discord post
  depends on Main choosing to call `reply`.
- `main-answer.ts` answers a Main run's final text only for an **addressed person's message with a messenger**; its
  header says a report relay is deliberately not answered that way ("their text stays in Main's conversation, as
  before"). `1501745` removed the reply guard (`6ad1af2`), which existed to make the model call `reply` for exactly
  this case.
- So after `1501745`, a result reaches the person only when the model volunteers `reply`. This run's Main
  (`opencode-go/deepseek-v4.1-flash`) wrote prose instead, and the person got nothing.

## The shape of a fix (for triage, not decided)

- Make the Report's answer the Ticket task's job, not the model's: the report relay's final text is delivered to the
  Report's `startThread` (and to `latest message from` when it differs), the same way `main-answer` delivers an
  addressed message — i.e. extend the rule to a report relay instead of excluding it, and pin it with a test.
- Or: `report.ts` queues one Receipt for a Ticket whose thread has a channel, and the relay card becomes Main-only
  information. Cheaper, but it splits the answer between two writers.

Either way the test that should have caught this is a real-Discord journey, not a faux-messenger one: the e2e routers
call `reply` by construction, so they cannot see a model that does not.

## Two smaller findings from the same run

- The Executor wrote `hello.txt` and `world.txt` into `agent/tickets/`, not `agent/tickets/<ticketId>/`; the Ticket's
  own directory stayed empty, so `evidence/work/<ticketId>/` (the proof the skill looks for) holds nothing.
- `.agents/skills/verify-pivot/scripts/{transcript,spans,stop}.sh` exited 1 without a message in this run; `env.sh`'s
  run resolution and the `PIVOT_HOME` check compare a symlinked path (`…/verify/current/pivot`) with the resolved one
  the process carries, so `stop.sh` left the host running until it was stopped by hand. The evidence here was captured
  by running the same queries directly.

## Answer

Fixed in `packages/core/src/main-answer.ts`: a Report relay whose card names a thread is answered by the run's final
text, the same way an addressed person's message is; `progress` and `idle` Reports ask for nothing, and a Report card
that says the answer stays in the conversation is untouched. Tests: `main-answer.test.ts` MA7, MA8, MA9 (MA8 fails
without the change). Both child issues are resolved by this one change.

Still open, from the same run: the Executor wrote outside its Ticket directory (`agent/tickets/` instead of
`agent/tickets/<ticketId>/`), and `verify-pivot`'s `transcript.sh`, `spans.sh` and `stop.sh` exit 1 silently when the run
is reached through `~/.pivot-dev/verify/current` (a symlinked path compared against the resolved one), which left the
verify host running until it was stopped by hand.
