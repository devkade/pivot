# Main loops on find_tickets for ten minutes, and a finished Ticket's result never reaches the thread

Status: needs-triage
Type: bug

## What a person saw

On the verify host, a request in Korean ("로그인 폼 버그 고쳐줘: login.txt 파일에 '버그 수정됨' 한 줄 써줘.") got its ack
(`On it: 로그인 폼 버그 수정 (ticket login-bug-e8692f829ad34add)`), and the Ticket completed 30 s later with the file
written, but no result was ever posted in the thread. Ten minutes later the run was stopped with the result still
undelivered.

## Evidence

Verify run `~/.pivot-dev/verify/20261119-225242` (code: `main` at `9b5e3ef` merged with `feat/person-language`; Main and
Executor on `opencodex` `zai/glm-5.3-flash`, thinking medium). `evidence/state/pivot.sqlite` (Main is conversation 1),
`evidence/state/telemetry.sqlite`, `evidence/host.log`, `evidence/transcript-lang.txt`,
`evidence/work/e8692f829ad34add/login.txt` (`버그 수정됨`).

Timeline (UTC):

- 13:52:49 trigger received; Main calls `create_ticket` with `triggerRef: "entry:1572972924334248097"` and gets
  `unknown_trigger: createTicket: the Trigger was never received`.
- 13:53:20 Main retries with `discord:1572972924334248097`; the Ticket opens and the ack is sent.
- 13:53:24 Main calls `find_tickets` (with a status filter), then `read_ticket`, then `find_tickets` with no arguments,
  again and again.
- 13:53:52 the Ticket finishes (`pivot.ticket` `outcome: completed`); its `ready` Report is never applied to Main's
  conversation (there is no `pivot.report` entry in conversation 1).
- until 14:03:32 (SIGTERM from `stop.sh`): 285 `find_tickets {}` calls and 6 with a status filter; 302 `pi.ai.request`
  spans, all `stop: toolUse`, about one every 1.5 s. One `pivot.outbox.send` in the whole run: the ack.

Every one of those turns has the same shape (entry 300):

```json
[{"type":"thinking","thinking":"Same state. End turn with no text."},
 {"type":"toolCall","name":"find_tickets","arguments":{}}]
```

The thinking also says "these watchdog triggers keep arriving"; no Watchdog notice reached Main in this run. The last
`find_tickets` result reads `counts: working 0, … completed 1`, and the next turn still says "Same state".

## Cause, in three layers

1. The model's action contradicts its thinking: it decides to end the turn and emits a tool call, every round. A tool
   call never ends the run. Not seen in the other runs on the same model that day; this run began with the failed
   `create_ticket` (see 4). Inferred from the entries, not reproduced.
2. A Report reaches Main only after Main's current run ends: `report.ts` submits it with `whenBusy: "followUp"`, as
   `receive.ts` does a person's message. A Main run that never ends starves both. Main was waiting for the Report and
   the Report was waiting for Main.
3. Nothing stops a looping Main run. `maxTurns` exists only for the built-in Executor (`runtime.ts`); the Watchdog
   watches Tickets, connections and Receipts, not Main. Here the model was free; on a paid model this is ~300 requests
   in ten minutes.
4. The start: `create_ticket`'s `triggerRef` description is "The triggerRef shown on the message, entry:triggerId"
   (`packages/core/src/tools.ts:67`, and `deliver` at :98). The model wrote the literal `entry:` prefix. The trigger
   card shows `[trigger discord:…]`.

## Reproduce

Tried on 2026-11-20, six fresh verify hosts on `zai/glm-5.3-flash`, the same Korean request, each watched for four
minutes after the ack (script: a launch, `say.sh`, `wait-for.sh` on the ack, then the run's telemetry and entries):

| Code | Runs | Loop | Result posted | First `create_ticket` failed on `entry:` |
|---|---|---|---|---|
| `main` at `2d17aa8` | `20261120-004339`, `-004805`, `-005239` | 0 of 3 | 3 of 3 | 0 of 3 |
| `main` + `feat/person-language` | `20261120-005734`, `-010222`, `-010655` | 0 of 3 | 3 of 3 | 2 of 3 (`entry:discord:…`, then the right ref) |

So the loop did not reproduce in six runs (10 to 14 model requests each), and a failed first `create_ticket` alone does
not start it: the two runs that failed first recovered and posted their result. Layer 4 does reproduce, and only with
the branch's longer `create_ticket` description in these runs: the model still prefixes `entry:`. Three is too few
runs to call that a difference between the two, but the description is wrong either way.

Also seen on `main` without the branch: Main passed no `title` in two of three runs, so the ack showed the brief's
first line (`On it: The person (만도리 ManDori, writing in Korean) asked: …`, slug `the-person`). That is what
`feat/person-language`'s `title` guidance addresses.

After `fix/trigger-ref-by-example` (`0c05945`: the description shows the shape by example, and an unknown ref is no
longer sent to `receive`), the same three-run check on `main` + `feat/person-language` + that branch
(`20261120-013717`, `-014142`, `-014609`): 0 of 3 first calls with `entry:`, 0 loops, 3 of 3 results posted.

Layers 1 to 3 stay as read from the one run above; the loop is rare on this model, which is why layer 3 (something
that stops a looping Main) matters more than a fix to the model's behaviour.

## Where the fix might live

- Layer 3 is `.scratch/watchdog/issues/01-no-turn-limit-and-who-stops-a-runaway.md`: a repeat-loop signal (the same
  tool with the same arguments N times in one run) should cover Main, and the action on Main is `abortMain`, which
  keeps every queued input.
- Layer 2: whether a queued Report or person's message may interrupt a Main run after some number of rounds.
- Layer 4: say the format by example in both descriptions ("the triggerRef on the trigger card, such as
  `discord:1572972924334248097`"); a pinned prompt change.
