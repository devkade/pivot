# `GET /api/plans` answers 500 while a plan card waits

The console's "승인 대기 계획" panel reads `GET /api/plans`. As soon as one standalone plan card waited, that route
answered `500 {"error":"internal","message":"internal error"}` instead of the card list, so the panel never showed the
card. This note records the reproduction, the request path, the cause, the fix and what could not be proven.

## 1. Reproduction

### On a running instance

The route is a person-only read (`packages/host/src/server/request.ts:123`, `plans: "person"`), so a plain loopback
request is enough. `<port>` is the `server.port` of that instance.

```console
$ curl -sS -i "http://127.0.0.1:<port>/api/plans"
HTTP/1.1 500 Internal Server Error
content-type: application/json; charset=utf-8
content-length: 47

{"error":"internal","message":"internal error"}
```

Before any standalone card existed, the same command answered `200` with an empty list:

```console
$ curl -sS "http://127.0.0.1:<port>/api/plans"
[]
```

The state that flips `[]` into the 500 is one document: a standalone `pivot.plan` whose `state` is `"proposed"`, named
in the `pivot.plan-index` document. It is written by the `plan` tool while `runtime.planApproval` is `"on"`, and it is
exactly the card the "승인 대기 계획" panel exists to show. A Ticket's proposed card revision (`planProposal` on its
`pivot.ticket-record`) puts the route in the same state.

Read the state without writing to it:

```console
$ sqlite3 -readonly "file:$PIVOT_HOME/bot/state/pivot.sqlite?mode=ro" \
    "select d.key_value, r.content from documents d
       join document_revisions r on r.document_id = d.id
      where d.kind = '\"pivot.plan\"'
      order by r.seq desc;"
plan-<id>|{"planId":"plan-<id>","rev":1,"state":"proposed","approval":"on",...}
plan-<id>|...{"state":"approved","approval":"off"}...   # decided or auto-approved cards do not trigger it
```

### Without an instance

The same two states come out of one real Pivot and one real server over an in-memory store — no state, config or card
of a running instance is touched. A scripted Main writes one card with the `plan` tool, and the route is read before
and after:

```console
before any card:        200 []
after the card waits:   500 {"error":"internal","message":"internal error"}
```

With the fix in this branch, the second read is `200` with the card:

```console
after the card waits:   200 [{"rev":1,"state":"proposed","approval":"on","title":"...","criteria":[{"id":"C1",...,
                             "check":{"path":"index.html"},"required":true,"status":"pending"}],"source":"plan",
                             "planId":"plan-<id>","updatedAt":...}]
```

### The regression test

`packages/core/test/plan.test.ts` (`a waiting card leaves the read as plain JSON, so the route that answers it can
serialize it`) reads a waiting card from `core.read({ kind: "plans" })` and serializes it, which is what the HTTP route
does. On the code before the fix it fails at the throwing step:

```console
$ node --test --test-name-pattern "plain JSON" packages/core/test/plan.test.ts
✖ a waiting card leaves the read as plain JSON, so the route that answers it can serialize it
  TypeError [Error]: Cannot use a settled overlay
      at nodeForTarget (.../@earendil-works/chord/dist/delta/tracker.js:422:15)
      at Object.get (.../@earendil-works/chord/dist/delta/tracker.js:318:22)
      at JSON.stringify (<anonymous>)
```

## 2. The request path

1. `packages/host/src/server/request.ts:350` — the route.

   ```ts
   if (path === "/api/plans") return { kind: "plans" };
   ```

   The kind is declared at `request.ts:27`; it is a read (`request.ts:86`, `plans: false`) that only a person may call
   (`request.ts:123`, `plans: "person"`).

2. `packages/host/src/server/handle.ts:218` — one line onto the core.

   ```ts
   case "plans":
     return json(await need().read({ kind: "plans" }));
   ```

3. `packages/core/src/core-api.ts:39` — every entry point runs through `guarded`, whose `catch` only re-wraps a
   `CoreError`, an ended session or a storage error (`core-api.ts:25`); any other error passes through untouched:

   ```ts
   throw translate(error, flags.ended || (await sessionEnded()));
   ```

4. `packages/core/src/read.ts:133` — the read dispatches to the core function.

   ```ts
   case "plans":
     return pendingPlans(rt);
   ```

5. `packages/core/src/plan-approval.ts:171` — `pendingPlans` opens a Durable **commit** (not a snapshot) and builds one
   view per waiting card. The line that leaves a live draft in the view was:

   ```ts
   views.push({ ...cardOf(plan), source: "plan", planId, updatedAt: at });
   ```

   and, for a Ticket's proposal, `plan-approval.ts:188`:

   ```ts
   views.push({ ...proposal, source: "ticket", ticketId, updatedAt: at });
   ```

   `cardOf` (`plan-approval.ts:199`) copies the card's arrays, but each criterion is only spread one level
   (`{ ...criterion }`), so the criterion's `check` object — and with it `check.cmd` — stayed a Durable draft node of
   the open transaction.

6. `packages/host/src/server/index.ts:68` — the answer is serialized after the commit has returned:

   ```ts
   function sendJson(res: ServerResponse, status: number, body: unknown): void {
     const json = JSON.stringify(body ?? null);
   ```

   Reading a property of a settled draft throws `TypeError: Cannot use a settled overlay` here, from Chord's delta
   tracker (`@earendil-works/chord/dist/delta/tracker.js`), so `JSON.stringify` throws.

7. `packages/host/src/server/index.ts:76` — the request handler's `catch` cannot name that error, so it takes the
   fallback:

   ```ts
   function faultOf(error: unknown): ApiError {
     if (error instanceof CoreError) return { code: error.code, message: error.message };
     const code = (error as { code?: unknown }).code;
     if (typeof code === "string") return { code: code as ApiError["code"], message: error instanceof Error ? error.message : "error" };
     return { code: "internal", message: "internal error" };
   }
   ```

   `internal` is the only code that maps to 500 (`packages/host/src/server/request-fields.ts:35`), and `internal error`
   is the message that reaches the browser.

On the client, `packages/console/src/state/actions/lists.ts:64` reads the route, and a failed read only sets
`state.plansRead.failed = true` (`lists.ts:72`): the catch turns the 500 into "this list could not be read", and
`packages/console/src/parts/plans.tsx:14` draws nothing when `state.plans.length === 0`, so the waiting card is
invisible rather than wrong.

## 3. What was proven, and what took the most proving

Proven, by running it (the reproduction in section 1 and the regression test):

- One criterion of the returned card is enough. `criteria[].check` was the field that still pointed into the read's
  transaction; `inputs`, `deliverables`, `nonGoals`, `assumptions`, `risks` and `verification` were copied and
  serialized fine.
- The throw happens **after** `pendingPlans` returns, in the route's `JSON.stringify`, which is why the core's own
  reads and the panel's error handler look healthy and only the HTTP answer is broken.
- A Ticket's proposed revision had the same defect, through `{ ...proposal }` at `plan-approval.ts:188`, where the
  whole `criteria` array was shared with the record rather than copied.
- The body is byte-identical to the running instance's: `{"error":"internal","message":"internal error"}`, because
  `faultOf` maps any error without a string `code` to exactly that.

What was suspected first and turned out wrong: a lookup keyed by ticket id that a standalone card has no ticket for, and
a document read returning `undefined`. Both would have failed *inside* `pendingPlans`; the function returned a complete
view, and the failure is in serializing it.

## 4. The fix

`packages/core/src/plan-approval.ts` — `pendingPlans` now detaches each view from the transaction while the commit that
read it is still open, so the answer is ordinary JSON and the route can serialize it:

```ts
/** A view as plain JSON, taken while the commit that read it is still open (see `pendingPlans`). */
function plain<T>(view: T): T {
  return copyJson(view, { omitUndefinedProperties: true }) as T;
}
```

used at both pushes (`plan-approval.ts:179` and `:188`), with `copyJson` from `@earendil-works/chord/json` — the
same deep copy the core already uses in `packages/core/src/runtime.ts`. `copyJson` reads the draft through the live
overlay, so the copy is complete and alias-free; `structuredClone` cannot be used, because a draft proxy is not
cloneable.

The tests that cover it:

- `packages/core/test/plan.test.ts` — `a waiting card leaves the read as plain JSON, so the route that answers it can
  serialize it`: a standalone proposal waits, the read is serialized, and the parsed criterion matches the card. This is
  the test that failed with `Cannot use a settled overlay` before the fix.
- The same file, inside `a weakening revision on a running Ticket waits for a person even with approval off`: one
  `assert.doesNotThrow(() => JSON.stringify(pending))` on the Ticket branch, whose criteria were shared with the record.

A fix in the route was possible too (serialize inside the read, or wrap the reply in a copy) but would leave the same
trap for every other caller of the read; the read is the boundary, so it gives plain values, as the rest of the core
reads do.

## 5. What could not be proven

- **No stack trace from the running instance.** Its stderr goes to the terminal it was started from (`/dev/ttysNNN`);
  no log file is on disk. The instance-side frames are therefore inferred from an identical reproduction (same route,
  same body, same state) rather than read off the failed request.
- **The `200 []` state was not re-observed on the live instance**: its state now holds cards, and writing one is out of
  scope. It was recorded before the card existed, and it is reproduced on a fresh store.
- **The instance keeps answering 500 until it is restarted.** It runs the code it loaded; this branch's fix is not in
  that process. Restarting it was out of scope for this Ticket.
- Nothing here proves how the instance's process relates to the checkout's `HEAD` at the moment it started; the
  explanation stands on the code path and the reproduction, not on that timeline.
