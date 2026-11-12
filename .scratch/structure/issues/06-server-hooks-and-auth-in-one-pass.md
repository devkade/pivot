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
