# Pivot verification map

This directory is the maintained source for verifying what a person can do with Pivot in Discord. Read this index, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify-pivot/scripts` from the repo root.

| Feature | File | Last driven |
|---|---|---|
| Ask for work in the channel, get a thread, its start line and the result | [new-ticket.md](new-ticket.md) | 2026-11-19: run `20261119-172015` (`ac3c7fe` merged into main, the note as `progress`'s `note` field, heartbeat window 15 minutes, `zai/glm-5.3-flash`) passed: ack, then the Executor called `progress` with `note` the moment `draft.txt` existed, Main got `state: progress (a note from the executor, not a heartbeat)` and passed it on as its own line ("First draft is in: … already usable"), then the result; one Ticket, `draft.txt` in its directory; no heartbeat was called, so the window after a note is held by `progress.test.ts` S11-window, not this run; 2026-11-16: run `20261116-173936` (`3e962f0`, an Executor's mid-work note) passed on the person's path with a real model: ack `On it: ... (ticket write-hello-3d550ac3564a03f2)`, then a heartbeat relayed as `Partial result ready: hello.txt now exists (3 bytes); verification still running.`, then the `note` as its own line before any result (`Note from the work: the partial result is ready — ... nothing is final yet.`), then the result; one thread, one Ticket, `hello.txt` = `hi` (2 bytes) in the Ticket's directory and Main's thinking quoted the note rule (`state: progress (a note from the executor, not a heartbeat)`); 2026-11-13: run `20261113-032205` (`e6258d1`, coding tools as agent entries for both roles) passed: ack, result in the thread, `--plain` filtered with no 👀; Main ran `pwd` itself in `agent/home` with no Ticket; 2026-11-11: run `20261111-180325` (`a68ffa1`) passed (ack `On it: ... (ticket write-hello-ad2b0053d08c408e)`, heartbeat, result in the thread); 2026-11-05: `3c89d3c` passed; `72dc6dd` failed (result also in the channel); after the prompt fix 3/3 passed (run `20261105-020436`); 2026-11-07: run `20261107-222030` (`57c7e12`, `routing.fanout` off) passed; 2026-11-10: run `20261110-040437` (`f5f7643`, codemode on by default in the Executor) passed; 2026-11-10: run `20261110-130241` (`eb76c93`, models from Pi's registry) passed for the ack, the result, the ignore and a request posted while the host was down (`crash.sh`, `--restart`: caught up, one ack, one result); on `opencode-go/deepseek-v4.1-flash` both files landed in `agent/tickets/` instead of the Ticket's own directory (the cwd gotcha above) |
| Follow up in a Ticket's thread; reopen an ended Ticket | [follow-up-and-resume.md](follow-up-and-resume.md) | 2026-11-13: run `20261113-032205` (`e6258d1`) passed: `deliver` `"resumed"`, no second ack, `hello.txt` = `hi`/`there`; the first post after F1 was Main's note, not the result; chat answered with no deliver; 2026-11-07: run `20261107-222030` (`57c7e12`, `routing.fanout` off) passed; 2026-11-10: run `20261110-094717` (`f5f7643`) passed for resume (`deliver` `"resumed"`, same id) and chat (reply, no `pivot.deliver`) |
| Stop a Ticket | [stop.md](stop.md) | 2026-11-13: run `20261113-032205` (`e6258d1`) passed: `pivot.stop` `"stopped"`, ticket `aborted`, no `done.txt`; the follow-up started a new Ticket in the same thread; 2026-11-07: run `20261107-222030` (`57c7e12`, `routing.fanout` off) passed; 2026-11-10: run `20261110-094717` (`f5f7643`) passed (`pivot.stop` `"stopped"`, ticket `aborted`; a later message started a new Ticket in the same thread) |
| Ask what is going on (a reply with no Ticket) | [status-reply.md](status-reply.md) | 2026-11-13: run `20261113-032205` (`e6258d1`) passed: channel reply to the question naming the ack's title, `pivot.main-answer`, no thread, no ack; 2026-11-11: run `20261111-180325` (`a68ffa1`, list_tickets folded into find_tickets and the Main answer rule) passed: Main called `find_tickets` with no arguments and ended its turn with text, which reached the channel with no `reply` call (`pivot.main-answer` span); 2026-11-07: run `20261107-222030` (`57c7e12`, `routing.fanout` off) passed; 2026-11-10: run `20261110-094717` (`f5f7643`) passed (channel reply naming the finished Ticket, no thread, no ack) |
| Pivot dies mid-work and comes back | [restart-recovery.md](restart-recovery.md) | 2026-11-13: run `20261113-032205` (`e6258d1`) passed: `pivot.recovery` `assignments:1`, both Tickets completed with one ack each, `done.txt` and `other.txt` written; 2026-11-07: run `20261107-222030` (`57c7e12`, `routing.fanout` off) passed; 2026-11-10: run `20261110-101705` (`f5f7643`) passed (`pivot.recovery` `assignments:1`; the caught-up request acked once and completed after ~28 min on a weak model) |
| Prompt layers: bot/AGENTS.md, agent/AGENTS.md, project AGENTS.md, environment section | [prompts.md](prompts.md) | 2026-11-13: run `20261113-033135` (`e6258d1`, seeded fixture) passed: composition per role, Main's reply with both canaries, both canary files in the Ticket's directory, the restart revision (exact conversation filter), the cap (exit 78, no content printed); 2026-11-09: run `20261109-011436` (`86de471`, restarts on `2af87a7`) passed; Main kept an old marker after an edit, see its Gotchas. 2026-11-10: run `20261110-104850` (`f5f7643`, seeded fixture) passed for the CLI blocks, Main's reply, the restart (stored revision) and the cap (exit 78); the Executor's canary files went outside its work directory on that model, see its Gotchas |

Not mapped yet: the host's page — on main since `4127612` and `d0b3d0d`, and its right-hand Extensions panel switches an entry on or off and picks its scope, writes the settings file after the boot's own check passes, and asks the supervisor for an overlapping swap; it is HTTP, not Discord, so it needs its own driver — Executor questions and answers (Attention, Blocked), retry after a failed Report, attaching a Ticket to another thread by link, several Tickets from one message, the Watchdog's notices in the channel, `read_health` (which now also lists `core/answer-not-delivered:<messageId>`), and an answer Discord refuses (`264f83d`: the Receipt ends `failed`, and `npm run status` and `read_health` name it instead of leaving it pending). Add a file when one of them is first verified.

## Branches not on main

None that change a journey here, as of 2026-11-20. `feat/executor-note` is on main since `935227a` (its journey is in the
new-ticket row) and `feat/person-language` since `74b0e72`: a Korean request gets a thread named in Korean, and the id in a
fallback line has an English slug (runs `20261120-005734` and `20261120-013717` drove the Korean thread name while the
`On it: ... (ticket <slug>-<16 hex>)` ack still existed).

`feat/no-start-ack` (branch, not merged as this was written) removes that ack: creating a Ticket posts nothing, Main says
one line in the new thread, and the core writes `ticket <displayId> opened: <title>` only if the thread is still silent
60 s later (`.scratch/delivery/issues/04-remove-the-start-ack.md`). Journeys below were driven while the ack existed; the
recipes are updated, and the ticket id now comes from `$S/ticket-for.sh "$MID"` (which reads `npm run status`) because the
thread no longer carries it.

## Baseline preconditions

- `$S/launch.sh` printed `ready`, and `$S/doctor.sh` shows only `ok` lines.
- The run is fresh (empty state) unless the recipe says otherwise. Each recipe starts from a new top-level message in #pivot-verify.
- Note the model the run copied (`evidence/config.json` → `models`). Behaviour varies a lot: on `opencodex/tokenmaxxing/deepseek-v4.1-flash-free` (run `20261110-101705`) one Ticket took 28 minutes and one Executor ignored its cwd; the timeouts here assume a stronger model and a step-wise wait are safer.
- The live instance (#pivot-test) is left alone. Never drive it.

## Driving conventions

- The person speaks only through `$S/say.sh`. Pivot is observed only through `wait-for.sh`, `messages.ts`, `transcript.sh` and `spans.sh`.
- A Ticket's thread id is the id of the person's message that asked for it (`$MID`).
- Inside a Pivot thread, post with `--plain`: every message there is addressed to Pivot. A mention is not needed there, and using one hides a broken thread detection.
- The Ticket id comes from the run's own state, never from the thread: `$S/ticket-for.sh "$MID"` reads `npm run status` and prints the Ticket whose Start Thread is that message.
- Wait by order (`--after <id>`), not by words: every text in a thread except the core's fallback line (`ticket <displayId> opened: <title>`) is written by a model, so read it yourself instead of matching it. A result longer than Discord's 1,900-character cut is several posts under one Receipt, so the transcript, not one post, is the proof.
- Give Executor work that leaves a file under its working directory. That file is the side-effect proof (`evidence/work/<ticketId>/` after `stop.sh`).

## Proof and skip reporting

- For each feature: the person's messages (`actions.jsonl`), the thread transcript, the spans, and the side effect. Name the run directory in the report.
- Report every negative check you made: one start line and no second, a `pivot.outbox.opening` span with `sent: 0` (the core's fallback never fired), no second thread, no new Ticket where none was expected.
- A wait that times out is a failure. Run `doctor.sh`, save the transcript and spans, then report. Do not retry until it passes and call that a pass.
- If a precondition cannot be met (provider down, bot not in the channel), report the feature as not verified with the failing `doctor.sh` line. Do not substitute `packages/e2e` for it.
