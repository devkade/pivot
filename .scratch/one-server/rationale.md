# One server: rationale

Status: needs-triage (architect Phase C checkpoint: the owner signs off the shape before any code)

Sketch: `sketch.ts` beside this file. It type-checks against `@pivot/core` with
`npx tsc -p .scratch/one-server/tsconfig.json`. Grounding (Phase A, outside the repo): `/tmp/architect-one-server/grounding/`.

## Problem

Pivot runs three processes and two transports to let a person watch and talk to it from a browser: the supervisor
(owns nothing), the host (opens `pivot.sqlite`, serves a Unix socket of eleven calls since `e7d78c7`), and
`@pivot/console` (its own LaunchAgent, HTTP and SSE on 4780, a client of that socket). The owner decided on one
server: the supervisor owns the public port, the host serves the HTTP API and the page, and "operator" retires as a
name. Four things make the shape non-obvious. The split was never decided on the record; its one stated reason is one
writer (`f8bc5ec`, check-deps B3), and B3 names the package this change deletes. A host generation listens only after
it opened the database, so ultimate's prepare-then-release overlap would be two writers. The supervisor changes only
by a human restart, so whatever it gains must not change with the API. And the split bought three things: a page that
survives a host SIGKILL, console edits that never restart Pivot, a console deploy that cannot break Pivot's.

## Usage (caller's view)

The README and four call sites open `sketch.ts`. `assemble.ts` calls `startHostServer({ core, models, identity, door })`
where it called `startOperatorServer`, and reports the port in `ready`. `supervisor-cli.ts` creates
`createPortProxy({ port: publicPortFromSettings(...) })` and hands it to `createSupervisor`. A script or the CLI POSTs
JSON with an `Origin` header instead of framing over a socket. The browser keeps its fetch-history, merge-by-id,
reopen-with-`after` loop byte for byte; it now also carries a generation swap.

## Shape

Data first. `ChildMessage.ready` carries `listenPort: number | null`, a fact the supervisor may apply twice (a reopen
re-sends it). `PortProxy` has four verbs (`activate`, `hold`, `stall`, `close`) and a `Stall` union of three constant
answers, so the supervisor stays a pure state machine with a fake proxy in its tests. `Request` is a tagged union from
one pure parser that holds every bound; `WRITES` is a `Record` over its kinds, so a new kind without a write flag does
not compile. `Door` makes a tailnet request admissible only when Serve published the port, and `Admission` carries a
login only after the allowlist matched. `Reply` is `json | asset | stream`, so `handle` decides what to answer and the
shell decides how to write it; no `node:http` type crosses into the logic (per boundary-discipline).

The port handoff is a byte proxy. It pipes to the live generation's loopback port, queues while none is live, and
reads a request head only to answer one of its three constant 503s. The swap stays stop-then-start; the queue, not an
overlap, covers the gap. An SSE stream still ends at a swap, as it ends today at a SIGKILL, and the browser's merge
protocol makes that cost one reconnect.

Interface depth: the host exposes `startHostServer(options) -> { port, close }` and hides routing, admission,
validation, the operations, SSE, the static allowlist and the tailnet. The socket's `<service>.<member>` table and the
console's ref-counted Hub are deleted: both existed to cross a process boundary that is gone (per subtract-before-you-add).

Checks, not sentences: B3' (exactly one file opens the database), B11 (the literal `"operator"` lives in one file),
B12 (the supervisor's files import only `node:*`), per encode-lessons-in-structure.

## Synthesis decision

Three candidates, each told a different port handoff: a byte proxy (opus), the listening handle passed over IPC (glm),
and anything structurally different from a proxy (deepseek, which passed each accepted socket's descriptor). The
cross-judge (glm-5.3-flash) and the picker scored independently against `/tmp/architect-one-server/rubric.md` and both
chose **candidate 1** as the base: the smallest supervisor (a byte-blind proxy, held by B12), the strictest one-writer
rule (B3' counts openers rather than restricting one package), and the move order that runs the socket beside the new
server until the new one is proven.

Grafted: from candidate 2, the constant stall answers (`restarting`, `disabled`), which give `server.enabled: false` an
answer instead of a queue that never drains, and the per-kind write flag. From candidate 3, domain first (move the
operations into `server/handle.ts` while the socket still serves through them, so step 1 is verified by today's tests)
and the typed `Door`. From main's console work (`e7d78c7`), three requests the candidates never saw: `deliver`
(`receive`'s `deliverTo`), `agent` and `configure` (`core.setAgent`), plus `agents` (the model catalogue with prices).

Rejected: candidate 2's listening-handle handoff (one acceptor holds only by protocol ordering, a SIGKILL leaves a
refusal window, and the stall answers would live in two processes); candidate 3's descriptor handoff with the tailnet in
the supervisor (~200 lines and a policy that changes, in the process a person restarts); candidate 2's one-time
migration of the stored `"operator"` id, kept as an open question because B9 forbids the host to write documents.

## Tradeoffs accepted

- We accept that a server change restarts Pivot and a bad one can take it down, in exchange for one process. Static
  files are the exception: `classifyChange` leaves `server/static/**` alone because they are read per request.
- We accept one core watch per open tab, in exchange for deleting the Hub. `maxStreams` bounds it and answers 429.
- We accept that a new `server.port` takes effect on a supervisor restart only, in exchange for a proxy that never rebinds.
- We accept that every API byte passes through the supervisor, in exchange for a supervisor that knows no HTTP. The
  proxy is copy-only, so it changes when Node's net semantics change, not when the API does.
- We accept that a failed server deploy is a failed Pivot deploy: `deploy.sh`'s gate and rollback replace the
  console's non-fatal restart step.

## Alternatives considered

- **Listening handle over IPC** (cluster style). Hides the hop but not the gap: two descriptors on one backlog race to
  accept, and nobody can answer while no child holds the handle unless the supervisor re-binds it.
- **Supervisor serves the page and proxies `/api` only.** Puts the routes, the auth matrix and the static files, the
  surface most likely to change, in the process that must change least.
- **Keep the socket as internal transport, HTTP in the host.** Two ways to do one task (`.scratch/slim-core/review.md`
  rows 3-4 warned of exactly this); the next agent copies whichever it opens first.
- **Child binds the public port, no supervisor socket.** Every swap is a refused connection and the first boot failure
  answers nothing.

## Open questions and risks

- Keep the stored `"operator"` source id behind an alias read (this sketch), or add a core-side one-time migration to
  `"user"` so only one spelling exists? And does the home thread keep its stored key `operator:home`?
- Is "the page recovers after one reconnect" the renegotiated proof for the console's accepted SIGKILL journey (`d43c2c3`)?
- `server.enabled: false` now leaves the supervisor answering "disabled" on the port. Is that the off state, or should
  the supervisor not bind at all? AGENTS.md wants an off option byte for byte unchanged; with one process that is impossible.
- Should a bad server change roll back automatically now that it is also Pivot's change?
- Does anything depend on core definition B vs C or on subagents? Not this sketch: the server is core plumbing under both.
- Risk: the tailnet module now lives in the host, so each generation re-adopts the Serve mapping and a SIGTERM's teardown
  drops remote access for the length of a swap. Adoption is idempotent (`tailnet.test.ts`); the gap is untested.
- Risk: `maxPending` evicts the oldest held connection with the restarting 503 during a long crash loop; the page's 2 s
  retry should absorb it, untested.

## Next implementation step

Move the eleven operations out of `packages/host/src/operator/services.ts` into `packages/host/src/server/handle.ts`
behind `Request`, with the socket still serving through them, and keep every `operator-*` test green unchanged.

## Move order

1. **Domain first.** `server/request.ts` and `server/handle.ts`; `operator/services.ts` becomes a thin adapter onto
   them. Verified: `operator-services.test.ts` and `operator-protocol.test.ts` unchanged and green; new unit tests for
   `parseRequest`, `WRITES` and `statusOf`; reads-commit-nothing moved onto `handle`.
2. **Host serves HTTP beside the socket.** `server/{index,admit,stream,assets,tailnet}.ts` and `static/`, on an
   ephemeral port from `assemble.ts`; the console process still runs. Verified: the six console test files ported to
   the host server, including the 503-while-closed and static-allowlist cases.
3. **Supervisor owns the port.** `proxy.ts`, `ready.listenPort`, `publicPortFromSettings`, B12. Verified: supervisor
   tests with a fake proxy; an e2e that SIGKILLs the child under open SSE streams and sees a held request answered by
   the next generation; the `verify-pivot` journey.
4. **Delete the console process and the socket.** `packages/console/`, `operator/`, the console LaunchAgent and its
   `deploy.sh` step; B3' replaces B3; `migrate.ts` probes the port instead of `operator.sock`. Verified: `check:deps`,
   the e2e operator suites rewritten against HTTP, `verify-environments`.
5. **Retire "operator".** `server/source.ts`, B11, `server.*` keys moved by `migrate.ts`, docs (`overview.md`,
   `environments.md`, GLOSSARY "Operator server"). Verified: a migrate fixture with the old keys; a core test that an
   `"operator"`-sourced Ticket still authorizes `say`; `npm run check:dev`.

## Carry-over table

The 20 items of `grounding/how.md`, plus what `e7d78c7` added.

| # | Item | Fate | Where |
|---|---|---|---|
| 1 | The services and `say`'s source check | kept | `handle`; check widened to `isUserSource` |
| 2 | Error codes and status mapping | kept, frame codes dropped | `ApiErrorCode`, `statusOf` |
| 3 | Reads commit nothing | kept | `handle`'s read arms |
| 4 | Lazy core, `unavailable` | kept | `HostServerOptions.core` getter |
| 5 | Subscription contract | kept | `server/stream.ts` |
| 6 | SSE contract | kept | the shell in `server/index.ts` |
| 7 | Hub semantics | **dropped** | one watch per stream, `maxStreams` |
| 8 | Browser reconnect protocol | kept, unchanged | `static/app.js`; now also covers swaps |
| 9 | Auth matrix | kept, typed | `admit` over `Door` |
| 10 | Static allowlist | kept | `server/assets.ts` |
| 11 | `/api/access` payload | kept | `handle(access)` |
| 12 | Tailscale adopt and teardown | kept | `server/tailnet.ts`, re-adopted per generation (idempotent) |
| 13 | Route bounds | kept | `BOUNDS` in `request.ts` |
| 14 | Exit 78; bind failure names the key | kept | child unchanged; `createPortProxy` names `server.port` |
| 15 | Socket-file lifecycle; migrate's liveness probe | **replaced** | no socket; the probe connects to `server.port` |
| 16 | `operator.enabled` off state | kept as `server.enabled` | proxy answers "disabled"; byte-identical impossible (open question) |
| 17 | Stored `"operator"` source id | kept as data | `USER_SOURCE_IDS` alias (open question) |
| 18 | One writer (B3) | kept, stronger | B3' |
| 19 | What the split bought | 1 kept, 2 paid | SIGKILL: queue plus merge. Edits and deploy isolation: lost by design, except static files |
| 20 | Per-home port | kept | `server.port` per settings file |
| 21 | `chat.deliver` into an Executor (`e7d78c7`) | kept | `Request.deliver`, `WRITES.deliver = true` |
| 22 | `agent.configure` / `agent.settings` | kept | `Request.configure` / `Request.agent` |
| 23 | `agent.catalogue` with prices | kept | `Request.agents`, `ModelCatalogue` |
