# One executor contract a conversation and a pane driver both satisfy

Status: ready-for-agent
Type: task
Blocked by: 02

`ExecutorContext.workDir` for every Executor, named only through `TicketPath`; `Evidence` required where a Report enters;
`lastProgressAt` moved by accepted progress reports; `maxSessions` as a count whose refusal is a `failed` Report;
`claim.json` as the only durable memory an external Executor gets; `reconcile(openTickets, workDirOf)` so a killed
generation that never ran `stop` still leaves the pane dead. `stop`'s proof stays in the contract test (the core's
best-effort swallow is named, not changed).

## Done when

The executor contract suite covers the new members; a fake pane driver proves re-attach after a restart, no injection into
a busy pane, a claim that carries evidence, and a proven dead pane after `stop`.

## Verified, and one residual (2026-11-12)

Merged and deployed (`2226998`). Executor contract suite covers the new members; the full e2e is 595/595; the SIGKILL
cascade that exposed the async turn between the stop guard and `start` is fixed (`mkdirSync`).

`verify-pivot` run `20261112-172741` shows P7 half done: the core made `agent/tickets/<id>` and the profile's cwd is
that directory, yet the built-in Executor still wrote `hello.txt` into `agent/tickets/` (the work root). So `workDir`
exists and is the session's cwd, but nothing stops a model that names an absolute path through `bash`, and the
environment text it reads does not name the Ticket's own directory. Confinement covers `write`/`edit` only. Left open:
name the Ticket's directory in the text the Executor reads, and decide whether `bash` is confined at all.
