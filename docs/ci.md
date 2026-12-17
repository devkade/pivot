# CI

Pull requests merge into `dev`; a release merges `dev` into `main`, makes the release commit there, and merges the tag
back into `dev`. `main` takes nothing else.

## Required-status-check caveat

On docs-only changes, `.github/workflows/check.yml` skips the workflow, so requiring `unit` or `e2e` would leave those checks pending and block merges. If these jobs become required, move the skip condition into the jobs so they still report a status.

## release.yml: the tag

A red `verify` means the tag on `origin` names a tree that is not a release: cut a new patch tag. Deleting and re-tagging
is what the release policy forbids (a tag on `origin` always names what was attempted).

## Coverage split

Several sessions on one host running the suite at once pushed the load past 50 and made 3–4 tests per run miss their wall-clock deadlines; run one after another, the same code failed none.

## Comparing review context on an isolated Ticket

`packages/e2e/test/qa/` is an experiment. The ordinary e2e selector runs its offline tests. It never enables a reviewer, logging or model calls on a deployed instance.

Run `node --test packages/e2e/test/qa/*.test.ts` for the evidence and relay contracts. The opt-in experiment spends model credits. Use a configured Pi provider, a fresh private output directory whose parent exists, a clean checkout and Chrome. Substitute a provider and model from your local registry.

```sh
node packages/e2e/test/qa/run.ts --yes --provider PROVIDER --model MODEL --out .scratch/qa-run
```

`--scene ui-1` limits the run to one input. `--arm baseline`, `--arm review` or `--arm compact` selects one delivery method. The full matrix contains 27 Tickets. Each uses an in-memory Pivot core, a temporary Executor directory, a fake channel, an actual model for the built-in Executor and Main, and at most four model calls per role plus one optional independent request. Only `report` and `reply` are exposed to those roles. No instance config or Discord token is needed. Model traffic is real. Keep the run directory private and remove it after analysis.

### Evidence

The collector reads rendered shortcut labels in the built console, rows in the environment guide and records from two silent child processes. Each surface has a positive example, a counterexample and a withheld observation. These small classification tasks measure review of supplied observations. They do not establish that a model can discover a bug unaided, implement a change, or operate a real messenger.

The owner supplies the requirement and reference answer. The reviewer receives the requirement without that answer. The baseline Executor gets the observed record. The full review adds a separate model judgment with its evidence. Compact review gives the Executor a short source label and keeps the independent answer blind. It skips that extra request for a missing record. Each Ticket ends with a section Report that quotes the observation and identifies its source. A negative verdict describes the candidate under review, not a failed attempt to run the investigation.

Read `results.jsonl` for the message actually delivered, the expected and parsed verdict, source mention, event citation and literal observation match after whitespace normalization. A missing record has no quotation score. A matching string measures traceability, not whether an explanation is sound. Inspect disagreements and the actual text. The per-arm JSON files hold the evidence, package, model usage, elapsed time, build and Ticket identity. Sum input, cache reads, cache writes and output once per request. Report cache reads separately. The elapsed interval excludes shared browser setup. A timeout or tool error can leave a partial file. Do not count missing results as successes.

### Using the contract

In `review.ts`, create a new scope for each Ticket revision, build and run. Use non-sensitive identifiers and constraint text. Record events in causal order with a criterion, surface and optional parent, then pass the index returned by `context()` to the reviewer. Use `explain(id)` to resolve the evidence chain. `judge()` checks scope and evidence availability. An expected count enables an exact comparison across all matching observations. For prose, a model or human must still decide whether the supplied evidence supports the claim. The returned observations feed `ReportCompletion.observations` within its existing size limits.

The dev projection accepts synthetic samples only. The prod projection drops sample content and supports count checks without message bodies. Neither projection is a sanitizer for arbitrary input. Do not use real user records, credentials or private material in fixtures or metadata.

### Investigation records on an isolated host

`packages/e2e/test/qa/observe.test.ts` replays the incidents behind #695 in temporary directories, each with a real `telemetry.sqlite` written through `openTelemetry`. It reads the span rows back from that file and answers where the run first diverged. `node --test packages/e2e/test/qa/observe.test.ts packages/host/test/handover-replay.test.ts packages/host/test/contention-live.test.ts` runs them; none calls a model.

- `replaySteerAsQueue` sends a message with `mode=steer` while a Main run is going, once with a tool boundary in that run and once without one. The records say what was chosen (`pivot.receive`: `input.choice`, `input.setting`, `input.mode`, `input.whenBusy`, `destination`, `submission`), what Durable admitted (`pi.durable.submit` `result=queued`, linked to the receive span) and where it went (`pivot.submission` `stage=placed` with `wait.ms`, `entry`, `run`, `joined`). `joined=false` is the steer the next run took because no boundary arrived; with the boundary `joined=true`.
- `replayEmptyToolResult` has Main call a tool that returns `isError` and an empty output list. `pivot.tool.result` keeps `shape=empty-blocks`, `is_error=true`, `blocks=0`, `tool.name`, `tool.call` and the text length; `dev` adds `text.sample`, `prod` does not.
- The handover replay records `preparing`, `draining` and `cancelled` for one swap: `handover-journal.jsonl` holds the stages with `elapsedMs`, and `pivot.handover.drain` holds the pending counts at the drain request and `outcome=resumed` when the supervisor's wait cancelled it.
- `replayTicketPath` drives a whole Ticket with the built-in Executor: a background job, a plain answer that ends the run, a blocked Report with its question, then the person's answer and a ready Report. Read back: `pivot.ticket.idle` for `waiting`, `job`, `queue` and `person` with their `idle.ms`, `pivot.run` records naming the Ticket on every run of its Executor conversation, and `pivot.deliver.handoff` naming the submission the delivery became (`job:j1`, `trigger:…`).
- `packages/host/test/contention-live.test.ts` opens a real host over a real `telemetry.sqlite` with Durable's SQLite storage wrapped as `main.ts` wraps it, and reads `pivot.sqlite.commit.duration`, `pivot.event_loop.delay` and `pivot.event_loop.delay.p99` back from `telemetry_metrics` after Node's own event loop histogram has sampled a window.

Records call no model, so their token cost is zero. Measured with `recordCost` over the steer replay: 32 span rows, 10 952 bytes of span payload in a 69 632-byte file; the new records were `pivot.receive` 2 rows and 881 bytes (two messages), `pivot.submission` 5 rows and 1 946 bytes (about 390 bytes each), `pivot.run` 10 rows and 3 036 bytes (about 300 each). The tool replay's one `pivot.tool.result` row held 410 bytes. Storage grows with the records a Profile keeps, so the `prod` default (no `text.sample`) is the cheaper one.

## Compile cache

Measured locally on the e2e suite at `PIVOT_KILL_REPEATS=1`: user CPU 2m58 and 2m52 without the compile cache, 1m40 and 1m34 with (a cold cache each time started from an empty directory).
