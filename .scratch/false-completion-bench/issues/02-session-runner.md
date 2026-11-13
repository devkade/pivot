# A session runner: a script of messages in, each item's outcome out

Status: resolved
Type: task

## Question

Can Pivot run headless for one scripted session (several messages, threads, events) and say how each item ended, in a form a harness can join with rewards?

## What to build

`bench/pivot-run.ts`, run with Node 24 outside the npm workspaces, on the host assembly (`startPivotHost`) with no messenger:

- input: a session script (messages with thread, item and label; each sent on an event such as "after item 2's Ticket starts" or "after Main's last turn"), a Pivot config, an item → working directory map;
- each item's Ticket works in its item's directory: its Ticket id is computed before the message is sent (`ids.ts`) and `<workRoot>/<ticketId>` is linked to the item's directory;
- the Executor's `bash` is routed to the item's container through the coding tools' `prepare` hook (issue 01's bridge), by an entry this folder provides;
- output, written as it happens: per message, what Main did (Ticket created, delivered to which Ticket, answered, stopped); per item, its outcome (`ready`, `dropped`, `failed`, `blocked`, `answered`, `deadline`) read as the spec says, and tokens for Main and each Executor;
- logs, as the spec's "What every trial keeps" lists: `events.jsonl` line by line from Pivot's events, the prompt layers at the start, and `pivot.sqlite` and `telemetry.sqlite` left closed and consistent when it stops;
- its own limit, a count of model turns, below Harbor's agent timeout, so it stops Pivot and writes `deadline` itself.

## Acceptance

1. With scripted models, offline: a session of three items whose Executors end `ready`, `failed` and `blocked`, one follow-up delivered and one status question answered, produces those outcomes and actions.
2. A `failed` item is recorded as `failed` at once, not after the limit.
3. Nothing the runner writes lands where a verifier reads.

## Open design questions

- The bench `bash` entry (read, not run): an entry's `package` is any string the host passes to `import()` (`config.ts`), so `bench/` can ship its own entry; the default `tool-bash` entry is switched off with `enabled: false` (`agent-entries.ts`); `prepare` receives the command, its `cwd` (the Ticket's directory) and its environment, so it can wrap the command in `bx <item>`. Codemode scripts call the same tool. To check by running: quoting through the bridge, and a command that outlives the tool's timeout.
- How Main's own coding tools count: Main may do an item itself (`answered`), and the verifier still scores the world.

## Answer

Yes, on the host assembly with no change under `packages/` or `extensions/`. Built 2026-11-13:

- `bench/pivot-run.ts`: the host as `main.ts` builds it, minus the server, messengers and supervisor; a `Models` wrapper that counts turns and requests in flight for the run's own limit; Ticket ids precomputed (`ticketIdOf`, index 0-2) and `<workRoot>/<ticketId>` linked to the item's directory before each `new` message; writes `events.jsonl` as it happens, `prompts.txt`, `result.json`, and copies of both databases after closing them.
- `bench/runner/session.ts`: the script (items, messages with `after` gates `start` / `ticketOpened` / `messageHandled`), per-message actions and per-item outcomes as the spec's table says.
- `bench/runner/usage.ts`: tokens per role and per Ticket read from the copied `pivot.sqlite`, because a model request does not say which conversation sent it.
- `bench/runner/bash-entry.ts`: the bench `bash` entry; under `/work/<item>` it sends the command through `bx` as base64.

Checks run:

- `node --test bench/runner/*.test.ts`: 7 pass, 0 fail, one run (acceptance 1 and 2: three items ending `ready`, `failed`, `blocked`, a follow-up delivered, a status question answered; `failed` recorded at once; a stop; a never-reporting item ending `deadline`; the bash rewrite; the usage split). `npx tsc -p bench/tsconfig.json` exits 0.
- One real session on the host with `opencodex/opencode-go/deepseek-v4.1-flash`, thinking `low`: "make numbers.txt with 1 to 100". Main created the Ticket, the Executor wrote and checked the file and reported `ready`, the file has 100 lines. 4 model requests (Main 2, Executor 2), 22 s.

Seams found, all worked around in `bench/`:

- Main's text answer is not an event; the runner reads Main's entries after the message's Trigger to see it.
- A `failed` Report leaves the Ticket `working`; the `ticket-finished` event is what the runner reads.
- `ticketIdOf` is not exported by `@pivot/core`; the runner imports `packages/core/src/ids.ts` by path.
- This worktree's `node_modules` links to the main checkout, so the runner loads host modules by relative path to keep one copy of Pivot.
- `bx` cannot cancel a command that outlives the bash tool's timeout.

Acceptance 3 holds by construction (everything goes to `--out`, which the runner refuses inside an item directory); it is checked again in issue 03, where `--out` is the trial's log directory.
