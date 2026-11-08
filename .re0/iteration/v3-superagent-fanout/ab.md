# F5: the fan-out A/B

[plan.md](plan.md)'s F5 row: "A number: what fan-out costs and saves." This is that number, from one deterministic
scenario run twice, `routing.fanout` off then on, nothing else changed.

## Reproduce

```
node --test packages/core/test/fanout-ab.test.ts
```

Exits 0. No network, no model call: both Main and the Executor are faux-provider scripts (`mainForAB`, `execForAB` in
that file), so every count below is exact and reruns identically. The file also ran inside `npm run check` (1317 pass,
1 skip, the pre-existing skip; exit 0).

## The scenario

One Ticket created from a message, then three follow-ups in its Thread: an ordinary one, one the Executor always
tries to hand back, and a final one that ends with a ready report. Then a `stop`. The concurrency variant: two
follow-ups posted back to back while the Executor's first turn on them is still open, then a `stop` before either is
reported or handed back.

## Sequential: create, 3 follow-ups, 1 handback, then a stop

| fanout | Main turns | Main input cards | Executor deliveries | hand-overs, no Main turn | handbacks | releases | duplicates | lost | steps before hand-over |
| ------ | ---------- | ----------------- | -------------------- | ------------------------- | ---------- | -------- | ----------- | ---- | ------------------------ |
| off    | 11         | 3                  | 3                     | 0                          | 0          | 0        | 1           | 0    | [1, 1, 1]                 |
| on     | 3          | 1                  | 3                     | 3                          | 1          | 0        | 1           | 0    | [0, 0, 0]                 |

## Concurrent: two follow-ups mid-run, then a stop with neither settled

| fanout | Main turns | Main input cards | Executor deliveries | hand-overs, no Main turn | handbacks | releases               | duplicates | lost | steps before hand-over |
| ------ | ---------- | ----------------- | -------------------- | -------------------------- | ---------- | ----------------------- | ----------- | ---- | ------------------------ |
| off    | 6          | 2                  | 2                     | 0                           | 0          | 0                        | 0           | 0    | [0, 4]                    |
| on     | 0          | 0                  | 2                     | 2                           | 0          | crash (ReadAfterWrite)  | 0           | 0    | [0, 0]                    |

## What the numbers say

Fan-out moves work off Main, it does not change whether the Executor is reached. **Executor deliveries** is 3 and 3,
2 and 2: identical across the switch in both scenarios. The switch only changes the path to the Executor, not its
destination. **Main turns** is where the saving shows: 11 to 3 sequentially (fan-out costs under a third), 6 to 0
concurrently (fan-out costs nothing on Main for the happy path). **Main input cards**, the number of times Main is
asked to choose among candidates, drops from 3 to 1 sequentially: the two ordinary follow-ups never surface a
decision to Main at all; only the handback does, because ownership genuinely came back. **Steps before hand-over**
(Main-turn steps between a follow-up's post and the moment the Executor has it) is 1 per follow-up off, 0 on: off,
every follow-up waits for a Main decision before the Executor ever sees it.

**Handbacks** is 0 off, 1 on, for a structural reason, not a script choice: `handback` throws `CoreError("fanout_off")`
unconditionally when `routing.fanout` is not true (`handback.ts`), checked before any commit. With the switch off, a
Trigger already delivered to a Ticket has no way back to Main except a `report`; the scenario's designated follow-up
is refused and the Executor falls back to doing it as ordinary work. That refusal is itself a finding: off, the
protocol this experiment adds does not exist at all, not even partially.

**Releases is the sharpest result.** Sequentially, releases is 0 both ways because the final report ends the Ticket
before `stop` is ever called; nothing is left to release, on purpose (this run proves the mechanism's absence of
cost on the happy path, not its presence). Concurrently, off's `releases: 0` is `stop.ts`'s rule gated on
`routing.fanout`: with the switch off, a `stop` on a Ticket with undelivered-but-ledgered Triggers relays nothing new,
today's unchanged behaviour. On, `stop` is supposed to release both stranded Triggers in the same commit and instead
**crashes**, every time: `ReadAfterWrite: Tx.scanTasks() cannot read tables after the first table write`. The trace is
`releaseStranded` (stop.ts) to `releaseRecord` (handback.ts) to `candidatesIn`, a table read, run on a transaction that
already wrote a doc on the previous loop iteration. One stranded Trigger releases cleanly (checked by hand with a
throwaway probe before writing this in); two or more never do. The Ticket is left open and `stop` keeps crashing on
every retry; this is not a one-off, it reproduces every run. This is a genuine cost the concurrency case put a number
on that the sequential case, and every existing fan-out test, never exercised: none of them stops a Ticket holding
two or more live hand-overs at once. It is a real gap in F3's release mechanism, not fixed here (`packages/core/src`
is out of scope for this task); it belongs with the F3/F4 owners as a filed finding.

**Duplicates and lost are 0 wherever measured**, confirmed by a forced replay of the first follow-up's Trigger in the
sequential case (`result: "duplicate"`, no new delivery) and by reading every sent Trigger's disposition at the end
(always defined, never pointing at a Ticket that ended without a release). The crashed concurrent `on` run is the one
case this check could not run to its "stopped" conclusion, because `stop` itself never returns there; nothing about
it is "lost" in the sense the model promises (the disposition still names the live, if now unstoppable, Ticket), but
it is also not sound evidence that nothing is lost, because the scenario cannot finish.

## What this does and does not cover

This measures **structure and bookkeeping**: how many turns, cards, hand-overs, and releases a fixed, scripted
sequence of events produces under each setting. It does not measure:

- **Model quality.** Both Main and the Executor are scripts (`scripted()` routers over text markers), not a model
  deciding anything. A real model's turns, token counts and misroutes are not represented here at all.
- **Wall-clock.** Every count is a step the script and the core's own telemetry control (a span ending, a
  `PivotEvent` firing, a call counted on the faux provider), never a timer. "Steps before hand-over" is Main-turn
  count, not time.
- **Misrouting.** The faux model cannot misroute, because it has no judgment to misapply: every branch it takes is a
  fixed string match the test wrote. A real Main or Executor could decide wrongly in ways this table is structurally
  unable to show, in either direction of the switch.
- **The release crash's blast radius.** This A/B shows the crash exists and is deterministic for exactly two
  stranded Triggers; it does not establish whether three or more behave the same way, whether it recurs across
  Tickets, or what a fix costs.

## Limits found while measuring, recorded for later readers

Two timing lessons the A/B needed that the existing kit's helpers don't carry by default, kept here rather than in
the test's own comments since they are about the harness, not the scenario:

- `newTicket`'s `assignmentStarted` callback (`executor.whenStarted`) resolves once `plugin.start` begins, not once
  the Executor's own first model turn lands; posting a follow-up immediately after can race the Ticket's own
  "started" bookkeeping. Waiting on the Executor script's own call count first (`exec.whenCalls(1)`) avoids it.
- `conversation.submit`'s `whenBusy: "steer"` resolves once the Executor's first turn on a delivery is accepted, not
  once a tool call that turn makes (a `handback`, a `report`) and its own follow-up turn finish. The `pivot.deliver`
  telemetry span is not, by itself, proof that a report inside that delivery has committed; the Executor script's own
  call count is.
