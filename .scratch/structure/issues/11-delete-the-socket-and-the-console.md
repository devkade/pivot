# One server, one process, one command's worth of deletion

Status: ready-for-agent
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
