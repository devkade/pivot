# One HTTP server with the push slot and an exhaustive auth map

Status: ready-for-agent
Type: task
Blocked by: 02

`packages/host/src/server/{request,admit,webhooks,handle,stream,assets}.ts`, with `Request` parsed in one place, `WRITES` and
`AUTH` as Records over its kinds, `Door` of `loopback | tailnet | funnel` (Funnel admits push only), and webhook routes
mounted at `/webhooks/<entryId><path>` from the composed table before the port opens. `WEBHOOK_BODY_BYTES` (1 MiB) and
`WEBHOOK_MAX_HEADERS` (64) bound a webhook. The extension authenticates its sender; a `public` route cannot answer 2xx without a
`VerifiedSender`.

`server.enabled: false` means the supervisor does not bind the port at all (01, answer 4b); `npm run status` reports
the server off. No `stop` or `retry` request kind is added for the Watchdog (01, answer 8).

## Done when

Admission-table unit tests pass; an e2e posts a signed webhook that becomes a Trigger and a Ticket; a Funnel door refuses a
person route; the console's routes work as a client of the same server; with `server.enabled: false` nothing listens on the port.

## Done

Built in one pass, domain first (`.scratch/one-server/rationale.md`'s move order, steps 1 and 2; the supervisor's port
and the console's deletion stay with issues 10 and 11).

**The domain.** `packages/host/src/server/request.ts` holds one `Request` union of fourteen kinds, two Records over
those kinds (`WRITES`, `AUTH` of `person | push`), `BOUNDS`, `statusOf`, and the two parsers that mint a `Request`:
`parseRequest` for HTTP and `parseCall` for the socket's members. A kind missing from either Record is a type error.
`server/handle.ts` is the one switch onto the core; `server/stream.ts` opens one core watch per stream.
`packages/host/src/operator/services.ts` is now an adapter onto them (267 lines to 97): the socket still serves every
operation through `handle`, and `operator-services.test.ts`, `operator-protocol.test.ts` and the `operator` e2e suite
pass unchanged.

**The server.** `server/index.ts` (`startHostServer`) binds `127.0.0.1`, serves the person's API, SSE, the page from an
allowlist (`server/assets.ts`) and the webhook routes, and takes `maxStreams` (a count). `server/admit.ts` states the
matrix once: `Door` of `loopback | tailnet | funnel`, `admit(headers, door)` and `allowed(request, admission)`, which
reads `AUTH` and `WRITES` rather than three checks that could drift. Funnel admits `push` only, and a `door` route
does not exist over Funnel. `server/webhooks.ts` mounts the composed `webhooks` table at `/webhooks/<entryId><path>`
before the port opens, refusing a duplicate path at boot; it is the only file that spells the prefix.

**The push slot.** `packages/extension-api/src/webhook-api.ts`: `WebhookAPI { kind, routes }`, `DoorRoute`,
`PublicRoute`, `WebhookRequest` (raw bytes, bounded headers, an `emit` the host fills with the mounted entry so one
entry cannot push as another), `PublicReply` (a 2xx demands a `VerifiedSender`), `verifyHmac`, `verifySecret`,
`WEBHOOK_BODY_BYTES` (1 MiB), `WEBHOOK_MAX_HEADERS` (64). `compose.ts` needed no change: the `webhooks` map the P0
frame built already carries the new shape.

**Settings and status.** `server.{enabled,port,maxStreams}` in `config.ts`/`config-schema.ts`, each with its default in
its schema description and a row in `docs/environments.md`. `server.enabled: false` builds no server object in
`main.ts`, so nothing binds; `npm run status` prints `server: off (server.enabled is false; nothing listens)`.

### Tests

- `packages/host/test/server-admit.test.ts`: "admit: a loopback door takes the loopback authority and nothing else",
  "admit: a tailnet door needs the authority, an allowed login and a matching Origin", "admit: a Funnel door
  identifies nobody and takes only its own authority", "the admission table: who may ask for what, over every request
  kind", "every request kind states whether it writes and who may call it".
- `packages/host/test/server-request.test.ts`: "parseRequest: the routes a person has, and the bounds on each",
  "parseCall: the socket's members land on the same Request union", "statusOf maps each code to one status",
  "mountWebhooks: one namespace per entry, and a duplicate path fails the boot", "webhookUrlOf names what a sender
  posts to", "status says whether the server runs".
- `packages/host/test/server-http.test.ts`: "the server answers a person's reads on loopback and refuses a write with
  no Origin", "the page is the allowlist and nothing else", "a webhook route is mounted under its entry, verifies its
  own sender and emits a Trigger", "a Funnel door serves a public webhook route and refuses every person route", "a
  public route that answers 2xx without verifying its sender is a server fault, not an answer", "a follow stream opens
  as SSE and is bounded by maxStreams", "no core open: every request that needs one answers unavailable, and access
  still answers", "a host assembled with no server config listens nowhere: that is what server.enabled false means".
- `packages/e2e/test/webhook/webhook.e2e.test.ts`: "a signed webhook becomes a Trigger and a Ticket; an unsigned one
  becomes nothing" (real host assembly, real core, built-in Executor, faux models; `npm run test:webhook -w @pivot/e2e`,
  and `scripts/e2e-affected.json` points `packages/host/src/server/**` at it).

Checks: `npm run typecheck`, `npm run check:fast` (951 tests, 0 failures), the `operator` e2e suite (26 tests). The
full e2e was not run: three other issues share this machine.

### Deferred, and why

- **The console process still talks the socket.** Its routes are served by the new server and proven by the ported
  tests, but pointing the page at the host's port is the overlap swap (issue 10) and the deletion is issue 11. The
  host's server therefore takes an ephemeral port by default so the console keeps 4780; `server.port` pins it.
- **One route differs from the console's.** `POST /api/say` with a `ticketId` routes into that Ticket's start thread
  (the socket's `chat.say`), while the console's page expects its text to be prefixed `[re: ticket <id>]` and sent to
  Main. Issue 10 must pick one when it moves the page; the host's semantics are the socket's.
- **The tailnet is not moved.** `admit` takes a `tailnet` and a `funnel` door and is tested on both, but nothing
  publishes them yet: `server/tailnet.ts` moves with the console (issue 10), so `main.ts` passes a loopback door.
- **No B14 check.** The `/webhooks/` prefix lives in `server/webhooks.ts` alone by construction; adding the rule
  touches `scripts/check-deps.ts` and its shared fixture test while three issues run in parallel, so it waits for 09.
- **No `stop` or `retry` request kind** (01, answer 8), and no read attach point (01, answer 1): every reader is an
  HTTP client of this server.
