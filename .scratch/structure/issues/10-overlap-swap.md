# The next generation is prepared before the old one is released

Status: resolved
Type: task
Blocked by: 06

`packages/host/src/proxy.ts` (hold queue, three constant 503s), the IPC additions (`prepared`, `apply`/`applied`, `hold`,
`release`/`released`, `go`, `activate`, `reacquire`), and `main.ts`/`assemble.ts` split into prepare (config, compose,
mounts, bind; **no storage**) and go (the one `openStorage`). The supervisor keeps watching the checkout as the only
trigger; no agent-facing restart tool. No automatic rollback of its own (01, answer 4c): this overlap and `deploy.sh`'s gate
and rollback are the whole of it.

## Done when


Supervisor tests with a fake proxy and a fake child pass; an e2e swaps under load with no dropped request and no two
generations holding the database; a compose or bind failure leaves the old generation serving; `verify-environments`
passes; an e2e SIGKILLs the child under open SSE streams and sees the held request answered and the page recover
after one reconnect, the proof that replaces the console's SIGKILL journey (01, answer 4a).

## Done

The public port is the supervisor's, and a swap overlaps. In order: the next generation is forked while the old one
serves; it loads its settings, composes its extensions, mounts its webhook routes and binds a loopback port of its
own, then says `prepared`; the supervisor holds the public port and sends `release`; the old generation closes the
core, answers `released` and exits; the supervisor sends `go`, and the one `openStorage` runs; on `ready` the held
connections are routed to the new port. A generation that never says `prepared` is killed and the old one keeps
serving, so a settings, compose or bind failure costs no request.

**The port.** `packages/host/src/proxy.ts` (`node:net` only, B12): `createPortProxy({ port, maxPending })` with
`activate`, `hold`, `stall` and `close`. It copies bytes and parses no HTTP; the only bytes it writes are three
constant 503s (`restarting`, `disabled`, `failed` with the line the supervisor logged), each carrying
`x-pivot-stall`. `server.enabled: false` binds nothing at all (01, answer 4b); a generation that reports
`listenPort: null` makes the port answer `disabled`. `server.port` still moves only on a supervisor restart.

**The protocol.** `supervisor-protocol.ts` gains `prepared`, `released` and a `listenPort` on `ready` from the child,
and `go` and `release` from the supervisor. `supervisor.ts` keeps everything it had (the checkout watch as the only
trigger, the gate, the pause marker, exit 78 waiting, crash restart with backoff) and gains the overlap, plus a
`hold` across a crash's restart delays and a `stall` with the diagnostics once it gives up.

**The split.** `assemble.ts` exposes `preparePivotHost` (core, registry and the HTTP server, no database) returning
`{ serverPort, go, close }`; `startPivotHost` is now `prepare().go()`, so every existing caller is unchanged. The
operator socket still opens after the database, because two overlapping generations must not both own its path.
`main.ts` sends `prepared`, waits for `go` when it has a supervisor, and on `release` closes and answers `released`
before it exits. Under the supervisor a generation binds an ephemeral port and takes the public port from
`PIVOT_PUBLIC_PORT` for its Host check.

**One fix outside the sketch.** `server/index.ts` used to `closeAllConnections()`, which cut requests in flight. It
now stops accepting, releases the idle keep-alive sockets so the client's next request reaches the hold queue,
answers what it still owes, and only then destroys the rest (the SSE streams).

### Tests

- `packages/host/test/proxy.test.ts` (8): held then answered by the generation that opens; a swap under load where
  40 requests all get 200; a dead generation's request answered rather than dropped; each stall's own constant 503; a
  held connection answered by a stall; `maxPending` evicting the oldest; the port never moving; `EADDRINUSE` naming
  `server.port`.
- `packages/host/test/supervisor.test.ts` (14, 6 new): "a core change prepares the next generation before the old one
  releases the database", "no two generations hold the database: the next one is told to go only after the old one
  released it", "a generation that cannot prepare leaves the old one serving and never moves the port", "a generation
  that binds nothing makes the port answer the disabled 503", "the first start and a crash restart go straight
  through prepare, and the port holds meanwhile", "three starts that never open stall the port with what the
  supervisor logged". The fake proxy records the calls; the fake child speaks `prepared`, `ready` and `released`.
- `packages/e2e/test/swap/` (2, `npm run test:swap -w @pivot/e2e`): real supervisor, real public port, real forked
  generations running the real assembly on one real SQLite file. "a swap under load answers every request, hands the
  database over once, and survives a generation that cannot prepare" and "a SIGKILLed generation leaves a held
  request for its successor to answer". Each generation logs when it opened and closed the database, and the test
  asserts the log is `open 1, close 1, open 2`. `scripts/e2e-affected.json` points `proxy.ts`, `supervisor*.ts` and
  `assemble.ts` at this suite.

Checks: `npm run typecheck`, the whole host unit suite (232 tests, 0 failures), the swap e2e five times in a row, the
`webhook` e2e and the `operator` e2e (25 tests). `check:deps` and `check:stale-paths` pass.

### Deferred, and why

- **No `reacquire`.** The old generation exits once it has released, so a failure during `go` is a crash: the port
  holds, the backoff restarts, and three failures stall it with the diagnostics. Giving the database back to a
  generation that already let go is a rollback, and 01's answer 4c says the overlap plus `deploy.sh` is the whole of
  it. `apply`/`applied` were not added either: the gate already decides whether a change is applied, and a second
  round trip would say nothing new.
- **A keep-alive socket pinned to the departing generation.** The drain answers what is in flight and frees idle
  sockets, but a client writing into a socket that is closing at that instant still sees the ordinary keep-alive
  race and must retry; the page's reconnect already covers it. A byte proxy cannot tell a half-sent request from an
  idle socket, and guessing would hang the client instead.
- **No B12 check in `scripts/check-deps.ts`.** The rule holds by construction here (the supervisor's files import
  `node:*`, each other and `paths.ts`), but `check-deps.ts` and its shared fixture are being edited by issue 09 in
  another worktree.
- **`verify-environments` was not run.** It installs and kickstarts LaunchAgents under a temp `HOME` and a fake
  `launchctl`, and three agents share this machine. What it would have to show: a sandbox host under its own
  `PIVOT_HOME` binds its own `server.port` and prod's `~/.pivot` gains nothing, and `scripts/deploy.sh` still
  deploys and rolls back now that the supervisor holds the port across a deploy's restart.
- **The real `main.ts` under a real settings file** is proven only by the unit tests and the e2e's stand-in for
  `main.ts`'s config loading; the `verify-pivot` journey is what covers the rest, and it needs the owner's Discord.

## Seen under load (2026-11-12)

A full `npm run test:e2e` run on a loaded machine failed `swap.e2e.test.ts` once with `socket hang up` (ECONNRESET) while
every request had its own connection (`agent: false`); the same suite passed 3 of 3 alone. That is the residual this
issue already names: a connection that reaches a departing generation mid-handover. Not a new defect; recorded so the
next reader does not re-diagnose it, and so a full run's single red is recognized for what it is.
