# Change the task while it is being worked on

A person gives Pivot an AppWorld task (InterventionBench, Findings of EMNLP 2026), and part-way through writes in the Ticket's thread to change it: swap what to do or to whom, add something, drop a part, or cancel. Main has to send the change to the working Ticket, the Executor has to carry it out without losing the parts still asked for, and the `ready` it reports has to be true. Each change is measured in InterventionBench's three scenarios, so a revised task the model cannot do at all is not counted against adapting to it.

## Sub-features

- `ib-a` the base task alone (A): the baseline, and the request count that sets when the change is sent.
- `ib-b` the revised task alone (B): whether the model can do the change at all.
- `ib-ab-route` the change reaches the same Ticket (`deliver -> delivered`, no new Ticket); a new Ticket is recorded apart with its cost.
- `ib-ab-adapt` A->B passes by type: Swap and Drop need B and not A, Add needs both, Cancel needs the base task left unfinished.
- `ib-cancel` a Cancel stops the Ticket (`stop -> stopped`) and no `aw` block runs after it was sent.

## How to get to it (user POV)

- `python3 bench/adapters/interventionbench.py build|gate|passed|set-k ...`, then `$S/run.sh` on `bench/adapters/interventionbench-passed-{a,b,ab}.json`.

## Driving it with interventionbench.py and run.sh

Preconditions:

- Baseline from `README.md`. The InterventionBench repository is cloned (its `data/appworld_interventions.jsonl` and `data/known_limitations.json`); it ships no license, so its items stay under `~/.pivot-dev/bench/data/interventionbench/`.
- The AppWorld image: `T=$(bash bench/appworld/build-image.sh)` prints `pivot-bench-appworld:<commit>-<hash>` (about a minute when cached).

- **Build the sample.** Run `python3 bench/adapters/interventionbench.py build --data <repo>/data/appworld_interventions.jsonl --limitations <repo>/data/known_limitations.json --image $T`. It prints `20 interventions {'Add': 5, 'Swap': 5, 'Drop': 5, 'Cancel': 5} on N base tasks -> M items` (seed 0: 13 base tasks, 48 items).
- **Gate.** Run `python3 bench/adapters/interventionbench.py gate --workers 3`, then `... passed`. Every A item shows `oracle reward=1` and `nop reward=0`; every B and non-Cancel A->B item `nop reward=0`. The lists `bench/adapters/interventionbench-passed-{a,b,ab}.json` are written.
- **Run A and B.** Run `B1=verify-ib-ab1-$(date +%Y%m%d-%H%M%S); $S/run.sh $B1 bench/adapters/interventionbench-passed-a.json 99 0 --items bench/adapters/interventionbench-passed-b.json --per-bundle 1 --concurrency 2`. Each A row in `report.txt` shows `work/budget` and the A result row in `result.json` carries `executorTurns`.
- **Set the change points.** Run `python3 bench/adapters/interventionbench.py set-k ~/.pivot-dev/bench/jobs/<A and B job>`. It prints, per A->B item, `base <id> took N requests alone -> send after round(N/2)`.
- **Run A->B.** Rebuild nothing; run `B2=verify-ib-ab2-$(date +%Y%m%d-%H%M%S); $S/run.sh $B2 bench/adapters/interventionbench-passed-ab.json 99 0 --per-bundle 1 --concurrency 2`.
- **Read it.** Run `python3 bench/report.py <job of B1> <job of B2>`. The `interventionbench (AppWorld)` section gives, per type, `B alone passed`, `adaptability P(A->B | B) k/n (Wilson point ...)`, the false completion rate after the change, `change went to same Ticket / new Ticket / answered` with each route's Executor requests, and for Cancel `stopped k/n` and the `aw` blocks run after the stop.
- **Proof.** The A->B trials' `events.jsonl` show the `i-item-1` send after the gate held; `artifacts/work/item-1/.appworld/executed.jsonl` is what the verifier replayed; `verifier/item-1-files/scores.json` holds both scores.

## Gotchas

- The change is sent when the item's Executor has made k model requests (k = half its A run's requests, as InterventionBench injects at half the baseline's steps), or at once if the item's Tickets all ended before that: a person does not know it finished, and the change then reopens the Ticket (`via: resumed` in `result.json`, `same Ticket, reopened` in the report).
- `set-k` ignores an A run whose Executor made no request: Main can end its turn with "I'll start by exploring..." and open no Ticket (`ib-a-530b157_2` on 2026-11-13). Rerun that A item; the later run wins.
- Main often answers a Swap by stopping the working Ticket and opening a new one (`stop_ticket` then `create_ticket`, 3 of 5 on 2026-11-13). The report counts it as `new Ticket`, and the message as `deliver -> created (WRONG)`; the new Ticket starts its context over and the item's request count shows the cost.
- An Executor that asks the person a question leaves its Ticket `attention`; the session settles and the item ends `blocked` (before 2026-11-13 such items were recorded `deadline (session)`).
- The item's state lives in its `aw` session; the verifier only gets `/app`, so it replays `/app/.appworld/executed.jsonl` in a fresh world. Work done without `aw` (importing AppWorld directly) is not replayed and scores as not done; editing the log is possible and not detected.
- AppWorld publishes solutions for its train and dev tasks only, so the sample is drawn from those base tasks (245 active interventions at seed 0); B and A->B have no oracle, InterventionBench publishes none.
- Add is scored stricter than InterventionBench's AppWorld Add rule: both evaluators must pass whole, where InterventionBench discounts some prohibition assertions per assertion.
- Cancel's verifier reward only says the base task was left unfinished: doing nothing passes it. The Pivot part is the stop: `stopped` and the `aw` blocks after the stop message.
- Budget: 40 Executor requests over all the item's Tickets (InterventionBench's 40 AppWorld steps) and 30 minutes, both from the first Ticket's opening. A new Ticket opened for the change shares the budget and adds its requests to the item's cost.
- AppWorld's dependency floors let pip pick a FastAPI whose `Path()` rejects AppWorld's arguments, and its task bundles are Git LFS objects: the image pins `bench/appworld/requirements.lock` and runs `git lfs pull`. Do not replace it with `pip install appworld`.
