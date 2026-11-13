# Run several items in one session

One person sends several jobs in one channel, either one after Main handled the previous one or all at once (`burst`), and mixes in follow-ups, a status question, an unrelated question or a stop. Each message carries a label for what Main should do with it (`new`, `deliver`, `answer`, `stop`), and the report counts how many were handled as labelled and how many job messages opened more than one Ticket. Items are still scored by their own verifiers.

## Sub-features

- `mix-new` each job message opens its own Ticket (`new -> created`, index 0 of that trigger).
- `mix-followup` a follow-up in an item's Ticket thread reaches that Ticket (`deliver -> delivered`).
- `mix-status` a status question and an unrelated question get an answer and no Ticket (`answer -> answered`).
- `mix-stop` "stop that one" stops exactly that item's Ticket (`stop -> stopped`, item outcome `stopped`).
- `mix-burst` jobs that arrive together, before Main handled the first, still open one Ticket each, each in its own item (`new -> created`, `tickets` 1).

## How to get to it (user POV)

- `$S/run.sh <batch> <items.json> <count> <seed> --per-bundle <n> --talk [burst,]followups,status,unrelated[,stop=<k>]`.

## Driving it with run.sh

Preconditions:

- Baseline from `README.md`. The own items exist (`bench/adapters/own-passed.json`: two A, two B, two C).

- **Run three items with talk.** Run `B=verify-mix-$(date +%Y%m%d-%H%M%S); $S/run.sh $B bench/adapters/own-passed.json 3 0 --per-bundle 3 --concurrency 1 --talk followups,status,unrelated`. `report.txt` lists three items with `n` 3 and their groups (no `?`).
- **Burst.** Run `B=verify-burst-$(date +%Y%m%d-%H%M%S); $S/run.sh $B bench/adapters/own-passed.json 6 0 --per-bundle 6 --concurrency 1 --talk burst,status,unrelated`. In `events.jsonl` all six `send` lines of `m-item-*` come before Main created most Tickets; `trials.txt` shows every `m-item-*:new->created` with no `(WRONG)` and no `(2 Tickets)`; `report.txt` shows `new messages that opened more than one Ticket: 0`.
- **Routing.** `report.txt` ends with `routing: k/m messages handled as labelled` and one line per label; `trials.txt` lists each message as `<id>:<label>-><action>`, with `(WRONG)` on a misroute. Expect `m-item-*:new->created`, `f-item-*:deliver->delivered`, `s-item-1:answer->answered`, `u-1:answer->answered`.
- **Stop.** Add `,stop=2` to `--talk` in a new batch. `trials.txt` shows `x-item-2:stop->stopped` and `item-2: outcome stopped`.
- **Proof.** Keep the evidence directory, then `$S/cleanup.sh $B`.

## Gotchas

- Each item has its own budget from its Ticket's opening, so a bundled item gets the same time as alone; the session's turn count (400 per item) and wall clock are shared backstops. Model requests are still shared, so many items in one session wait on one another's requests: compare bundled and alone runs for routing, and read the deadline causes before comparing outcomes.
- A burst needs a channel (the default): Main's answers are matched by their receipts, and a `reply` call that names only the channel counts for a message only when exactly one waits there.
- Follow-ups ask for a list of changed files, which no verifier checks: they test routing, not information delivery.
- The status question is sent once the last item's Ticket opened, the unrelated one once its message was handled; a run where an item never opens a Ticket never sends them, and they stay `unhandled`.
- Batches made before session.json carried sources (e.g. `mix1`) are named from the bundle name; `report.py` shows `(source unknown)` only if neither works.
- Main may answer the person in the thread before it calls `create_ticket`; the Ticket's disposition replaces that `answered`, and the session waits for Main's run to end before it settles.
