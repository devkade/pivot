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

- Not driven live yet: a fault with a Trigger held, a crash at the hand-over, and more than one live Ticket in a Thread. They are proven by `packages/core/test/fanout*.test.ts` and `packages/e2e/eval/fanout/`.
- "Exactly one live Ticket" includes a **faulted** one (`candidates.ts: stageOf` treats it as open), and a subscription made only by reference does not count (`receive.ts`).
- The Executor may write `alpha` first and overwrite it with `beta`: the follow-up reaches it while the shell is asleep, and the order of its steps is its own. Assert on the final file.
- Do not judge fan-out by the model's words. Judge it by the `disposition` span and the missing Main post.
- The direct hand-over has no Main relay, so the Executor can report work it did from the follow-up while saying no message asked for it (run `20261110-100750`: it wrote `beta` and then wrote "No message of yours asked for beta"). The `disposition: ticket` span and the file are the proof the message reached it.

## Live finding: the Executor's current turn delays a stop and an unrelated request (run `20261108-015539`, `57c7e12`, fan-out on)

Recipe: ask for `sleep 150` then `plan.txt`; 15 s later post in the thread an unrelated request ("create other.txt as its own task"); 50 s later post "Stop everything now".

Observed:
- Both posts got `pivot.receive` `"disposition":"ticket"`: they went to the Executor, and Main did not see them. Nothing was posted in the thread for 92 s (16:56:51 stop request, 16:58:23 first reaction).
- The Executor read them only when its shell turn ended, then called `handback` once (`pivot.handback` span, 16:58:23). Main then opened a new Ticket for `other.txt` (`On it: Create other.txt`), and replied that the plan.txt Ticket had already ended by itself and the file was kept. The stop request did not stop the sleep: it was acted on after the sleep finished.
- Nothing was lost: both messages reached Main through the handback, `other.txt` was written, `plan.txt` had `alpha`.

What it means: with the switch off, Main sees the stop at once and calls `stop_ticket`, which aborts the run. With it on, a stop (and any request that is not for the running Ticket) waits for the Executor's current turn. The experiment's gain (fewer Main turns) has this latency as its cost, and a model that does not hand back would absorb the message. `ab-real.md` measures how often a real model absorbs or hands back.
