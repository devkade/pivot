# The Harbor agent for Pivot, proved on our own file tasks

Status: needs-triage
Type: task
Blocked by: 01, 02

## Question

Does Pivot, installed in a bundle's `main` service, run a session against real models and get scored by each item's own verifier?

## What to build

- `bench/harbor/pivot_agent.py`, a `BaseInstalledAgent` modelled on Harbor's `pi.py` and Goose's `evals/harbor/agent.py`: Node 24 and Pivot at a pinned commit baked into the `main` image (no install per trial), the session runner started as a non-root user, its JSON copied into the trial's logs as it grows. Pivot's two databases are declared as artifacts, so Harbor copies them out after the agent phase and also after a timeout.
- Network for the agent: the opencodex proxy on the host gateway only.
- `bench/report.py`: joins rewards with outcomes and routing labels, prints the spec's numbers per group with Wilson intervals.
- Plumbing set: the codemode eval's file Tickets (`numbers`, `greet`, `trio`, `csv` and the long and tools sets) as Harbor tasks, run alone.

## Acceptance

1. Controls: `oracle` passes all, `nop` none, "`ready` without work" gives 100% false completions.
2. One run with `opencodex/opencode-go/deepseek-v4.1-flash` on the plumbing set reports outcomes, rewards and tokens per item.
3. A Harbor timeout leaves a `deadline` outcome in the logs, and nothing runs in `main` after the agent phase.

## Comments

2026-11-13. Built and run, not yet against every acceptance line:

- `bench/harbor/main.Dockerfile` and `build-main-image.sh`: Node 24 and this checkout (untracked `bench/` included) baked into `pivot-bench-main`; only the opencodex provider goes into the image's Pi `models.json`. The bench `bash` entry is linked in as the package `@pivot-bench/bash-entry`, because the host names a facet after its entry's package and a path is not a valid facet name (Chord: "is not a valid plugin name").
- `bench/harbor/run-in-main.sh`: socat gives Pivot a loopback port forwarding to the host's opencodex proxy, which refuses a non-loopback Host. `bench/harbor/pivot_agent.py`: a plain `BaseAgent` that runs it.
- `bench/pivot-run.ts` also makes the Ticket links inside the item container, since the Executor is told `<workRoot>/<ticketId>` and its bash runs there.
- `bench/run_batch.py` (seeded sample, one bundle per item, a `runs.jsonl` line naming the Harbor job) and `bench/report.py`.
- Gate (`bench/gate/`, by a subagent): 34 candidates, 30 with oracle 1 and nop 0.
- First measurement on those 30: `.re0/iteration/v4-measurement/first-run-30.md`.

Not done: the plumbing set from the codemode eval, the "`ready` without work" control, a non-root agent user, the network allowlist (the agent network is still public), and a check that nothing runs in `main` after a Harbor timeout.
