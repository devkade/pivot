# The next generation is prepared before the old one is released

Status: ready-for-agent
Type: task
Blocked by: 06

`packages/host/src/proxy.ts` (hold queue, three constant 503s), the IPC additions (`prepared`, `apply`/`applied`, `hold`,
`release`/`released`, `go`, `activate`, `reacquire`), and `main.ts`/`assemble.ts` split into prepare (config, compose,
mounts, bind; **no storage**) and go (the one `openStorage`). The supervisor keeps watching the checkout as the only
trigger; no agent-facing restart tool.

## Done when

Supervisor tests with a fake proxy and a fake child pass; an e2e swaps under load with no dropped request and no two
generations holding the database; a compose or bind failure leaves the old generation serving; `verify-environments`
passes.
