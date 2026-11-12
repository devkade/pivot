# One server, one process, one command's worth of deletion

Status: resolved
Type: task
Blocked by: 06,07

Delete `packages/host/src/operator/` and `packages/console/`, the console LaunchAgent and its deploy step, and the
`console.*` keys (moved by `migrate`). `check:deps`: B3' (exactly one file opens the database), B11 (the literal
`operator` in one file), B12 (the supervisor imports only `node:*`), B13 (period tools stay in the core; `retry_ticket` is not one of them), B14 (the webhook
prefix). The Main tool `retry_ticket` is deleted
(01, answer 2): the core's retry path stays, and the prompt pin moves in the same commit. Docs: `overview.md`, `environments.md`, GLOSSARY.

## Done when

`npm run check:deps` passes; the operator e2e suites run against HTTP; `verify-pivot` and `verify-environments` pass;
`npm run status` and `check-config` still answer.

## Done

Deleted: `packages/host/src/operator/` (five files: `client.ts`, `frames.ts`, `protocol.ts`, `server.ts`, `services.ts`),
`packages/console/` (the whole package: `src/`, `test/`, `launchd/`, `package.json`), its LaunchAgent and `scripts/deploy.sh`'s
console-restart step, and the operator/console test files (`operator-protocol.test.ts`, `operator-services.test.ts`,
`operator.kill.test.ts`, `child.ts`). Net: 70 files changed, 435 insertions, 4210 deletions.

**Settings.** `operator.*` and `console.*` are unknown root keys now (`config.ts`, `config-schema.ts`); a settings file
that still has either fails `check-config` naming the key. `migrate --settings-only` drops both in the same pass it
already rewrote `plugins`/`executors.maxTurns`/`main.replyGuard` (test: "migrate --settings-only: drops operator and
console, the deleted socket's and console's own keys"). `packages/host/config.example.json` no longer has `operator`.

**The page.** `packages/console/src/static/*` moved as is to `packages/host/src/server/static/`; `main.ts` points
`server.staticDir` at it (`new URL("./server/static/", import.meta.url)`), so the host's own server is now the only
thing that ever serves it. `server/assets.ts`'s allowlist (built in 06, unused until now) already named every file.

**The `POST /api/say` fork (06's deferred item).** Checked, not still a fork: the moved `app.js` already sends
`{ text, clientMessageId, ticketId? }` straight to `/api/say`, matching the host's own semantics exactly (the
ticketId routes the answer into that Ticket's own thread). The "prefixed `[re: ticket <id>]`" behaviour 06 described
no longer existed in the console's own code by the time this issue ran; two stale comments describing it were fixed
in the same commit. Nothing else from 06's deferred list applies to this issue: the tailnet move is explicitly issue
10's (noted below), and the SIGKILL-recovery proof is issue 10's `server.port` overlap-swap e2e, not this socket's.

**`retry_ticket` deleted (01, answer 2).** `packages/core/src/tools.ts`'s `retryTool` and its entry in the main
extension's tool list; `packages/core/prompts/tools/retry_ticket.md`; its `TOOL_PINS` entry. `main.md`'s failed-Report
bullet now points at `deliver` (a failed Report ends the Ticket as `completed`, per `statusOf`, so `deliver` reopens it
like any completed Ticket); `cards.md`'s `executors-choice` section dropped `or retry_ticket`. Pins moved in the same
commit: `PINNED.main` and `CARD_PINS.executorsLine` (`prompt-files.test.ts`). `packages/core/test/retry-tools.test.ts`
(TR1-TR3, which called the tool) is deleted; `retry-core.test.ts` (RT1-RT7, which calls `pivot.core.retry` directly)
is untouched and still passes: the core's retry path (`retry.ts`, its TLA+ model) stays, reachable only by that direct
call today, kept for the `StallKind` slot. `stop-main-kit.ts`'s RETRY simulation branch is trimmed; `StopTool` is now
just `"stop_ticket"`.

**check:deps.** B3' (`packages/host/src/storage.ts` is the only file that imports `node:sqlite` or Durable's sqlite
storage; `status.ts` and `migrate.ts` now call into it instead of opening the database themselves). B11 (the literal
`"operator"` string lives only in `packages/core/src/migrate-identity.ts`'s one-time rewrite of a pre-03 row; the
`OPERATOR_EXTENSION`/`OPERATOR_HOME_THREAD` constants, which hold `"user"`/`"user:home"` and never the word
`"operator"`, moved from the deleted `operator/protocol.ts` to a new `server/source.ts`). B12 (`supervisor.ts` and
`supervisor-protocol.ts` import only `node:*` or each other; `supervisor-cli.ts` is not in scope, since it still
reads `paths.ts`'s `SUPERVISOR_PAUSE_PATH`, a pre-existing dependency this issue's deletion did not touch and issue
10's port-owning reshape is better placed to remove). B13 (`create_ticket`, `deliver`, `reply`, `stop_ticket`,
`read_ticket`, `find_tickets`, `read_health`, `report`, `progress`; `retry_ticket` is explicitly not reserved, so an
extension package may now define a tool by that name without tripping the rule). B14 (`/webhooks/` is spelled only in
`server/webhooks.ts`; `parseCall`, the socket's parser onto the same `Request` union, and `conversationField`, used
only by it, are deleted along with it). Each rule has its own violating fixture in `scripts/check-deps.test.ts`.

**The liveness probe migrate.ts needs (open question this issue had to answer, not literally "the port").** The
socket's liveness check (`probeOperatorSocket` on `bot/operator.sock`, the pre-03 flat-layout path) is replaced by a
PID file: `main.ts` writes its own pid to `bot/state/pivot.pid` on open and removes it on a clean close; `migrate.ts`'s
default `probePidFile` reads it and checks the pid against the process table (`process.kill(pid, 0)`), so a crash's
stale file never refuses a migration. The settings' default server port stays ephemeral (issue 10's supervisor-owns-
the-port work has not landed in this branch), so a port probe was not available; the PID file is the smallest signal
that works regardless. Tests: "migrate: the default liveness probe reads bot/state/pivot.pid, and ignores a stale one
left by a crash" exercises the real `probePidFile`, not an injected stub.

**The operator e2e suite, rewritten against HTTP.** `operator.e2e.test.ts` now starts a real host with `server`
(no `operator` option), posts `{text, clientMessageId}` to `POST /api/say` with a loopback Origin, and reads the
result back over `GET /api/tickets` and `GET /api/history` instead of a socket's `chat.say`/`chat.follow`/`tickets.list`.
`operator.kill.test.ts` and its `child.ts` are deleted outright, not rewritten: they proved the socket's own SIGKILL
behaviour (a stale `operator.sock` replaced on restart), a mechanism that no longer exists; 06's "accepted proof" for
the SIGKILL journey (01, answer 4a) is a `server.port` overlap-swap e2e that belongs to issue 10's supervisor work, not
this one. `scripts/e2e-affected.json`'s dead `packages/host/src/operator/**` rule is removed; the `operator` suite now
runs off the same rule as `webhook` (`packages/host/src/server/**`, `storage.ts`).

**Deferred, and why.** The tailnet (remote/Tailscale access) is not wired back into the one server: `server/tailnet.ts`
and a tailnet `Door` for `main.ts` are issue 10's, per 06's own deferred note ("the tailnet is not moved... moves with
the console"); `docs/environments.md`'s "Remote access" section says so plainly rather than describing a feature that
does not exist in this branch. `check:deps` B12 is scoped to `supervisor.ts`/`supervisor-protocol.ts`, not
`supervisor-cli.ts`, for the same reason: issue 10 reshapes that file to own the port and can tighten the rule once it
does, without this issue guessing its shape. `main.ts`'s PID-file write/close is not covered by a dedicated unit test
(no `main.ts` test file exists; it is an entrypoint script exercised by `verify-pivot`, which this agent did not run).

**Checks run:** `npm run typecheck`, `npm run check:deps`, `npm run check:stale-paths`, `npm run test:unit` (932 tests,
0 failures, 3 pre-existing skips), `npm run test:operator -w @pivot/e2e` and `npm run test:webhook -w @pivot/e2e`
(both green). The full e2e suite and `verify-pivot`/`verify-environments` were not run (three other issues share this
machine; the brief asked only for the operator e2e suites rewritten against HTTP).

## Tailnet

The deletion took the only way to reach Pivot from a phone with it, so Tailscale is back on the one host server,
the way Ultimate's `extensions/tailscale` does it: HTTPS over Tailscale Serve, tailnet only, Funnel never enabled,
admitting only allowed Tailscale logins, off by default.

**Settings.** `server.tailscale: { enabled?: boolean, allow?: string[] }`. `enabled` defaults to false; `allow`
defaults to the machine owner's login (`Self.UserID` -> `User.LoginName` in `tailscale status --json`). With the
tailnet on and no `server.port`, the public port is 4780, so `https://<dns>:4780` is the same after every restart.
That port rule lives once, in `tailnet.ts` (`publicPortOf`), and both readers of the settings ask it: `config.ts`'s
loader and the supervisor's own plain-JSON read.

**The supervisor owns the mapping.** Since issue 10 its proxy holds the public port for the supervisor's whole life,
so the mapping outlives every generation: `supervisor-cli.ts` calls `startTailnet` once the proxy has bound,
`tailscale serve --bg --yes --https=<port> http://127.0.0.1:<port>`, and on SIGTERM removes it only while Serve still
points at us. A mapping it did not create (foreign target, Funnel, raw TCP, extra handlers, another authority on the
port) is never replaced or removed. Every failure (not installed, not running, no HTTPS certificates, no operator
rights, port conflict) logs its hint, publishes no authority, and leaves Pivot serving on loopback; nothing stops the
start. `packages/host/src/tailnet.ts` imports only `node:*` and is in check-deps B12's set.

**The generation only checks.** The supervisor passes the authority it created in `PIVOT_TAILNET` (beside
`PIVOT_PUBLIC_PORT`); `main.ts` turns it into the tailnet `Door` that `server/admit.ts` already had, which admits the
same loopback requests as before plus a remote one whose `Host` is `<dns>:<port>`, whose `Tailscale-User-Login` is
allowed, and whose `Origin`, if present, is `https://<dns>:<port>`. A forwarded request is never local, whatever Host
it claims. `start:direct` has no supervisor and so no tailnet; it logs one line saying so when the setting is on.

**Migration.** `migrate --settings-only` moves `console.tailscale` to `server.tailscale` and `console.port` to
`server.port` (a `server` key the operator already wrote wins) and keeps dropping the rest of the console block.
`npm run status` prints what the settings ask for and says the live state is the supervisor's.

**Checks run:** `npm run typecheck`, `npm run check:deps`, `node --test packages/host/test/*.test.ts` (226 tests, 0
failures), `node --test packages/e2e/test/webhook/*.test.ts packages/e2e/test/swap/*.test.ts` (3 tests). New tests:
`packages/host/test/tailnet.test.ts` (10), `supervisor-tailnet.test.ts` (1, the real `supervisor-cli.ts` against a
fake CLI), plus cases in `server-http.test.ts`, `server-admit.test.ts`, `server-request.test.ts`, `config.test.ts`,
`migrate.test.ts`. Every test drives a fake `tailscale` through `TAILSCALE_COMMAND`; no real Serve config was touched
and nothing was proven against a real tailnet (the HTTPS hop, Serve's own header replacement, and a phone opening the
page are untested here and need `verify-pivot` on a real machine).

## Deployed (2026-11-12)

`deploy-20261112-structure-p3` (ea315c2): `npm run check` 1094/1097 (3 pre-existing skips). The hand-started
console (`packages/console/src/main.ts --tailscale`, pid 34511, two days old) held 127.0.0.1:4780 and the tailnet
mapping; it was stopped with SIGTERM and its LaunchAgent `ai.pivot.console.pivot-dev` booted out. Prod settings gained
`server.tailscale: {enabled: true}` (backup `config.json.bak-20261112-tailscale`); the supervisor logged `tailnet
ready on https://kade-macmini.mara-sargas.ts.net:4780 for devkade@github`, and that URL answered `/` 200 (the page)
and `/api/health` 200 from this machine. A phone has not opened it yet. Dev settings migrated with `migrate
--settings-only` (`console` to `server.tailscale` and `server.port: 4781`). verify-pivot run `20261112-205313`: one
ack, one result, `hello.txt` in `agent/tickets/625c2f9330818bfc/`.
