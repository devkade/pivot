# Follow-up goes straight to the Ticket (routing.fanout)

Only with `routing.fanout` on, which is off by default. A person's follow-up in a Thread that exactly one live Ticket subscribes to goes to that Ticket's Executor with no Main Session turn. Main gets a write-only notice and posts nothing. Once the Ticket has ended there is no live subscriber, so the next follow-up goes through Main and reopens it as a Resume.

## Sub-features

- `fanout-direct` delivers a follow-up to a running Ticket without a Main reply in the thread.
- `fanout-fallback` routes a follow-up to an ended Ticket through Main (Resume), as with the switch off.

## Launch

`PIVOT_VERIFY_FANOUT=1 $S/launch.sh` writes `routing: {fanout: true}` into the run's config. Check `evidence/config.json`.

## Driving it

- **Ask for slow work.** `MID=$($S/say.sh "Run 'sleep 90' in the shell, then write plan.txt containing the single word alpha, and tell me.")`, then the ack as in `new-ticket.md` (`ACK_ID`, `TICKET`).
- **Follow up while it runs.** Wait about 15 s, then `F1=$($S/say.sh --in "$MID" --plain "Change of plan: after the sleep write the word beta to plan.txt instead of alpha.")`. Wait 30 s and run `node $S/messages.ts "$MID"`. The thread has no Pivot post between the ack and the person's follow-up: nobody answered it.
- **Result.** `$S/wait-for.sh "$MID" . --after "$ACK_ID" --timeout 600`. The post says plan.txt was written and contains `beta`.
- **Fall back.** After the result, `F2=$($S/say.sh --in "$MID" --plain "Now also append the word gamma on a new line of plan.txt.")` and wait for the reply. Main answers, passing it to the same Ticket.
- **Proof.** `$S/transcript.sh "$MID" fanout`, `$S/spans.sh`, `$S/stop.sh`. `spans.txt` has `pivot.receive` with `"disposition":"ticket"` for F1 and `"disposition":"main-session"` for the request and for F2, `pivot.deliver` with `"result":"delivered"` then `"result":"resumed"`. `evidence/work/<TICKET>/plan.txt` is `beta` then `gamma`.

## Gotchas

- Not driven live yet: handback, a stop while a fan-out Trigger is held, a fault with a Trigger held, a crash at the hand-over, and more than one live Ticket in a Thread. They are proven only by `packages/core/test/fanout*.test.ts`.
- The Executor may write `alpha` first and overwrite it with `beta`: the follow-up reaches it while the shell is asleep, and the order of its steps is its own. Assert on the final file.
- Do not judge fan-out by the model's words. Judge it by the `disposition` span and the missing Main post.
